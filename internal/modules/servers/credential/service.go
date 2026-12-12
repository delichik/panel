package credential

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
	id "panel/internal/platform/identity"
	"panel/internal/platform/secrets"
	sshx "panel/internal/platform/ssh"
)

type Service struct {
	db      *sql.DB
	secrets *secretstore.Store
}

const credentialSecretField = "ssh_credential"

type storedSecret struct {
	Password   string `json:"password,omitempty"`
	PrivateKey string `json:"privateKey,omitempty"`
	Passphrase string `json:"passphrase,omitempty"`
}

func NewService(db *sql.DB, secrets *secretstore.Store) *Service {
	return &Service{db: db, secrets: secrets}
}

func (s *Service) Create(ctx context.Context, req CreateRequest) (Credential, error) {
	if err := validateSave(req.Name, req.Type, req.Username, req.Password, req.PrivateKey, true); err != nil {
		return Credential{}, err
	}
	usages, err := normalizeUsages(req.Type, req.Usages)
	if err != nil {
		return Credential{}, err
	}
	now := time.Now().UTC()
	cred := Credential{ID: id.New("cred"), Name: req.Name, Type: req.Type, Username: req.Username, Usages: usages, CreatedAt: now, UpdatedAt: now}
	ciphertext, err := s.encrypt(cred.ID, cred.Type, storedSecret{
		Password: req.Password, PrivateKey: req.PrivateKey, Passphrase: req.Passphrase,
	})
	if err != nil {
		return Credential{}, err
	}
	err = orm.New(s.db).Insert(ctx, &models.Credential{
		ID: cred.ID, Name: cred.Name, Type: cred.Type, Username: cred.Username,
		UsagesJSON: usages, SecretCiphertext: ciphertext, CreatedAt: now, UpdatedAt: now,
	})
	return cred, err
}

func (s *Service) List(ctx context.Context) ([]Credential, error) {
	var rows []models.Credential
	if err := orm.New(s.db).From("credentials").OrderBy("created_at DESC").All(ctx, &rows); err != nil {
		return nil, err
	}
	out := make([]Credential, 0, len(rows))
	for i := range rows {
		out = append(out, toDomainCredential(rows[i]))
	}
	return out, nil
}

func (s *Service) ListPage(ctx context.Context, page, pageSize int, query, usage string) (httpx.ListPage[Credential], error) {
	usage = strings.TrimSpace(usage)
	if usage != "" && !isValidUsage(usage) {
		return httpx.ListPage[Credential]{}, panelerr.Validation("credential_usage_invalid", "Credential usage must be ssh or image_registry")
	}
	q := orm.New(s.db).From("credentials")
	if query != "" {
		term := orm.LikeEscaped(query)
		q.AndLike("name", term).OrLike("username", term)
	}
	if usage != "" {
		q.Where(`EXISTS (SELECT 1 FROM json_each(COALESCE(NULLIF(usages_json, ''), '["ssh"]')) WHERE value = ?)`, usage)
	}
	total, err := q.Count(ctx)
	if err != nil {
		return httpx.ListPage[Credential]{}, err
	}
	var rows []models.Credential
	if err := q.OrderBy("created_at DESC", "id ASC").Limit(pageSize).Offset((page-1)*pageSize).All(ctx, &rows); err != nil {
		return httpx.ListPage[Credential]{}, err
	}
	items := make([]Credential, 0, len(rows))
	for i := range rows {
		items = append(items, toDomainCredential(rows[i]))
	}
	return httpx.ListPage[Credential]{Items: items, Total: int(total), Page: page, PageSize: pageSize}, nil
}

func (s *Service) Update(ctx context.Context, credentialID string, req UpdateRequest) (Credential, error) {
	if err := validateSave(req.Name, req.Type, req.Username, req.Password, req.PrivateKey, false); err != nil {
		return Credential{}, err
	}
	usages, err := normalizeUsages(req.Type, req.Usages)
	if err != nil {
		return Credential{}, err
	}
	old, err := s.Resolve(ctx, credentialID)
	if err != nil {
		return Credential{}, err
	}
	if !containsUsage(usages, UsageSSH) {
		serverCount, err := orm.New(s.db).From("servers").Where("credential_id=?", credentialID).Count(ctx)
		if err != nil {
			return Credential{}, err
		}
		if serverCount > 0 {
			return Credential{}, panelerr.Conflict("credential_usage_in_use", "SSH usage cannot be removed while referenced by servers")
		}
	}
	if !containsUsage(usages, UsageImageRegistry) {
		registryCount, err := s.countImageRegistryRefs(ctx, credentialID)
		if err != nil {
			return Credential{}, err
		}
		if registryCount > 0 {
			return Credential{}, panelerr.Conflict("credential_usage_in_use", "Image registry usage cannot be removed while referenced by image registries")
		}
	}
	if old.Type != req.Type {
		if req.Type == TypePassword && req.Password == "" {
			return Credential{}, panelerr.Validation("credential_password_required", "Password credential requires a password when changing type")
		}
		if req.Type == TypePrivateKey && req.PrivateKey == "" {
			return Credential{}, panelerr.Validation("credential_private_key_required", "Private key credential requires a private key when changing type")
		}
	}
	now := time.Now().UTC()
	password := old.Password
	passphrase := old.Passphrase
	privateKey := string(old.PrivateKey)
	if req.Type == TypePassword {
		if req.Password != "" {
			password = req.Password
		}
		passphrase = ""
		privateKey = ""
	} else {
		password = ""
		if req.PrivateKey != "" {
			privateKey = req.PrivateKey
			passphrase = req.Passphrase
		}
	}
	ciphertext, err := s.encrypt(credentialID, req.Type, storedSecret{
		Password: password, PrivateKey: privateKey, Passphrase: passphrase,
	})
	if err != nil {
		return Credential{}, err
	}
	usagesRaw, err := json.Marshal(usages)
	if err != nil {
		return Credential{}, err
	}
	res, err := orm.RawExec(ctx, s.db, `UPDATE credentials SET name=?,type=?,username=?,usages_json=?,secret_ciphertext=?,password_secret='',private_key_path='',passphrase_secret='',updated_at=? WHERE id=?`,
		req.Name, req.Type, req.Username, string(usagesRaw), ciphertext, now.Format(time.RFC3339Nano), credentialID)
	if err != nil {
		return Credential{}, err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return Credential{}, panelerr.NotFound("credential")
	}
	return s.Get(ctx, credentialID)
}

func (s *Service) Get(ctx context.Context, credentialID string) (Credential, error) {
	var row models.Credential
	err := orm.New(s.db).From("credentials").Where("id=?", credentialID).First(ctx, &row)
	if errors.Is(err, sql.ErrNoRows) {
		return Credential{}, panelerr.NotFound("credential")
	}
	if err != nil {
		return Credential{}, err
	}
	return toDomainCredential(row), nil
}

func (s *Service) GetWithSummary(ctx context.Context, credentialID string) (CredentialDetail, error) {
	var row models.Credential
	err := orm.New(s.db).From("credentials").Where("id=?", credentialID).First(ctx, &row)
	if errors.Is(err, sql.ErrNoRows) {
		return CredentialDetail{}, panelerr.NotFound("credential")
	}
	if err != nil {
		return CredentialDetail{}, err
	}
	detail := CredentialDetail{Credential: toDomainCredential(row)}
	if row.Type == TypePrivateKey {
		// A private key that cannot be decrypted (for example when the secret
		// store key changed) still returns metadata; only the key summary is
		// omitted.
		if secret, err := s.decrypt(row.ID, row.Type, row.SecretCiphertext); err == nil {
			if summary, ok := sshx.SummarizePrivateKey([]byte(secret.PrivateKey), secret.Passphrase); ok {
				detail.KeySummary = &summary
			}
		}
	}
	return detail, nil
}

func (s *Service) Resolve(ctx context.Context, credentialID string) (ResolvedCredential, error) {
	var row models.Credential
	err := orm.New(s.db).From("credentials").Where("id=?", credentialID).First(ctx, &row)
	if errors.Is(err, sql.ErrNoRows) {
		return ResolvedCredential{}, panelerr.NotFound("credential")
	}
	if err != nil {
		return ResolvedCredential{}, err
	}
	secret, err := s.decrypt(row.ID, row.Type, row.SecretCiphertext)
	if err != nil {
		return ResolvedCredential{}, err
	}
	r := ResolvedCredential{ID: row.ID, Type: row.Type, Username: row.Username}
	r.Password = secret.Password
	r.PrivateKey = []byte(secret.PrivateKey)
	r.Passphrase = secret.Passphrase
	return r, nil
}

func (s *Service) Delete(ctx context.Context, credentialID string) error {
	count, err := orm.New(s.db).From("servers").Where("credential_id=?", credentialID).Count(ctx)
	if err != nil {
		return err
	}
	if count > 0 {
		return panelerr.Conflict("credential_in_use", "Credential is still used by one or more servers")
	}
	registryCount, err := s.countImageRegistryRefs(ctx, credentialID)
	if err != nil {
		return err
	}
	if registryCount > 0 {
		return panelerr.Conflict("credential_in_use", "Credential is still used by one or more image registries")
	}
	res, err := orm.RawExec(ctx, s.db, `DELETE FROM credentials WHERE id=?`, credentialID)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return panelerr.NotFound("credential")
	}
	return nil
}

func (s *Service) countImageRegistryRefs(ctx context.Context, credentialID string) (int64, error) {
	var count int64
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM image_registries WHERE credential_id = ? OR mirror_credential_id = ?`, credentialID, credentialID).Scan(&count)
	if err != nil && strings.Contains(strings.ToLower(err.Error()), "no such table") {
		return 0, nil
	}
	return count, err
}

func (s *Service) EnsureLegacySecretsMigrated(ctx context.Context) error {
	var rows []models.Credential
	if err := orm.New(s.db).From("credentials").All(ctx, &rows); err != nil {
		return err
	}
	for _, item := range rows {
		if err := s.migrateLegacySecret(ctx, item.ID, item.Type, item.SecretCiphertext, item.PasswordSecret, item.PrivateKeyPath, item.PassphraseSecret); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) migrateLegacySecret(ctx context.Context, credentialID, typ, ciphertext, password, keyPath, passphrase string) error {
	hasLegacy := password != "" || keyPath != "" || passphrase != ""
	if ciphertext == "" {
		if !hasLegacy {
			return panelerr.Validation("credential_secret_missing", "Credential secret is missing")
		}
		var privateKey string
		if keyPath != "" {
			raw, err := os.ReadFile(keyPath)
			if err != nil {
				return err
			}
			privateKey = string(raw)
		}
		var err error
		ciphertext, err = s.encrypt(credentialID, typ, storedSecret{
			Password: password, PrivateKey: privateKey, Passphrase: passphrase,
		})
		if err != nil {
			return err
		}
		if err := orm.New(s.db).From("credentials").Where("id=?", credentialID).UpdateColumns(ctx, map[string]any{
			"secret_ciphertext": ciphertext,
			"updated_at":        time.Now().UTC().Format(time.RFC3339Nano),
		}); err != nil {
			return err
		}
	}
	if _, err := s.decrypt(credentialID, typ, ciphertext); err != nil {
		return err
	}
	if keyPath != "" {
		if err := os.Remove(keyPath); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	if hasLegacy {
		return orm.New(s.db).From("credentials").Where("id=?", credentialID).UpdateColumns(ctx, map[string]any{
			"password_secret":   "",
			"private_key_path":  "",
			"passphrase_secret": "",
			"updated_at":        time.Now().UTC().Format(time.RFC3339Nano),
		})
	}
	return nil
}

func (s *Service) encrypt(credentialID, typ string, secret storedSecret) (string, error) {
	if s.secrets == nil {
		return "", panelerr.Validation("credential_secret_store_missing", "Credential secret store is unavailable")
	}
	raw, err := json.Marshal(secret)
	if err != nil {
		return "", err
	}
	return s.secrets.Encrypt(credentialID, typ, credentialSecretField, raw)
}

func (s *Service) decrypt(credentialID, typ, ciphertext string) (storedSecret, error) {
	if s.secrets == nil {
		return storedSecret{}, panelerr.Validation("credential_secret_store_missing", "Credential secret store is unavailable")
	}
	raw, err := s.secrets.Decrypt(credentialID, typ, credentialSecretField, ciphertext)
	if err != nil {
		return storedSecret{}, err
	}
	var secret storedSecret
	if err := json.Unmarshal(raw, &secret); err != nil {
		return storedSecret{}, panelerr.Validation("credential_secret_invalid", "Credential secret is invalid")
	}
	return secret, nil
}

func validateSave(name, typ, username, password, privateKey string, requireSecret bool) error {
	if strings.TrimSpace(name) == "" || strings.TrimSpace(username) == "" {
		return panelerr.Validation("credential_invalid", "Credential name and username are required")
	}
	if typ != TypePassword && typ != TypePrivateKey {
		return panelerr.Validation("credential_type_invalid", "Credential type must be password or private_key")
	}
	if requireSecret && typ == TypePassword && password == "" {
		return panelerr.Validation("credential_password_required", "Password credential requires a password")
	}
	if requireSecret && typ == TypePrivateKey && privateKey == "" {
		return panelerr.Validation("credential_private_key_required", "Private key credential requires a private key")
	}
	return nil
}

func (s *Service) HasUsage(ctx context.Context, credentialID, usage string) (bool, error) {
	cred, err := s.Get(ctx, credentialID)
	if err != nil {
		return false, err
	}
	return containsUsage(cred.Usages, usage), nil
}

func isValidUsage(usage string) bool {
	return usage == UsageSSH || usage == UsageImageRegistry
}

func containsUsage(usages []string, target string) bool {
	for _, u := range usages {
		if u == target {
			return true
		}
	}
	return false
}

func normalizeUsages(typ string, raw []string) ([]string, error) {
	if len(raw) == 0 {
		return []string{UsageSSH}, nil
	}
	seen := make(map[string]bool, len(raw))
	for _, item := range raw {
		u := strings.TrimSpace(item)
		if !isValidUsage(u) {
			return nil, panelerr.Validation("credential_usage_invalid", "Credential usage must be ssh or image_registry")
		}
		if typ == TypePrivateKey && u == UsageImageRegistry {
			return nil, panelerr.Validation("credential_usage_incompatible", "Private key credentials cannot be used for image registries")
		}
		seen[u] = true
	}
	out := make([]string, 0, len(seen))
	for _, candidate := range []string{UsageSSH, UsageImageRegistry} {
		if seen[candidate] {
			out = append(out, candidate)
		}
	}
	if len(out) == 0 {
		return nil, panelerr.Validation("credential_usage_invalid", "At least one credential usage is required")
	}
	return out, nil
}

func toDomainCredential(m models.Credential) Credential {
	usages := m.UsagesJSON
	if len(usages) == 0 {
		usages = []string{UsageSSH}
	}
	outUsages := make([]string, len(usages))
	copy(outUsages, usages)
	return Credential{
		ID: m.ID, Name: m.Name, Type: m.Type, Username: m.Username,
		Usages: outUsages, CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt,
	}
}
