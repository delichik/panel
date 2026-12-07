package keyassets

import (
	"bytes"
	"context"
	"crypto"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"panel/internal/modules/applications"
	"panel/internal/modules/certificates/proxycert"
	"panel/internal/modules/tasks"
	"panel/internal/platform/config"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
	id "panel/internal/platform/identity"
	"panel/internal/platform/paneltls"
	"panel/internal/platform/secrets"
)

type applicationRefresher interface {
	RedeployEnabledApplications(ctx context.Context) (int, error)
	ReconcileReverseProxy(ctx context.Context) error
}

type Service struct {
	db           *sql.DB
	logDB        *sql.DB
	cfg          config.Config
	secrets      *secretstore.Store
	tasks        *tasks.Service
	applications applicationRefresher
	exportDir    string
	importDir    string

	planMu      sync.Mutex
	importPlans map[string]*importPlan
	cleanupOnce sync.Once
}

type storedAsset struct {
	Asset
	certificateText      string
	privateKeyCiphertext string
}

type panelTLSMaterialReader struct {
	certificatePEM []byte
	privateKeyPEM  []byte
}

func (r panelTLSMaterialReader) ReadFile(_ context.Context, _ string, kind string) ([]byte, string, error) {
	switch kind {
	case "certificate":
		return r.certificatePEM, "panel.crt", nil
	case "private_key":
		return r.privateKeyPEM, "panel.key", nil
	default:
		return nil, "", panelerr.Validation("panel_file_kind_invalid", "Key asset file kind is invalid")
	}
}

type importPlan struct {
	ID        string
	FilePath  string
	Assets    []storedAsset
	Conflicts []ImportConflict
	ExpiresAt time.Time
}

// importPlanFile is the on-disk metadata written next to each preflight plan
// so orphaned plan files can be identified and cleaned after a restart when
// the in-memory importPlans map is gone.
const importPlanFileSchemaVersion = 1

type importPlanFile struct {
	SchemaVersion int    `json:"schemaVersion"`
	PlanID        string `json:"planId"`
	ExpiresAt     string `json:"expiresAt"`
}

type Option func(*Service)

func WithApplicationRefresher(refresher applicationRefresher) Option {
	return func(s *Service) { s.applications = refresher }
}

func WithLogDB(db *sql.DB) Option {
	return func(s *Service) {
		if db != nil {
			s.logDB = db
		}
	}
}

// SyncPanelTLS copies the selected TLS asset into the fixed listener
// location. The listener can then reload it without consulting the database.
func (s *Service) SyncPanelTLS(ctx context.Context, domain, assetID string) error {
	return s.syncPanelTLS(ctx, domain, assetID)
}

func (s *Service) panelTLSSelection(ctx context.Context) (string, string, error) {
	var domain, assetID string
	err := s.db.QueryRowContext(ctx, `
		SELECT
			COALESCE((SELECT value FROM runtime_settings WHERE key=?), ''),
			COALESCE((SELECT value FROM runtime_settings WHERE key=?), '')`,
		"panel.domain", "panel.tlsCertificateId").Scan(&domain, &assetID)
	if err != nil {
		return "", "", err
	}
	return strings.TrimSpace(domain), strings.TrimSpace(assetID), nil
}

func NewService(db *sql.DB, cfg config.Config, secrets *secretstore.Store, taskSvc *tasks.Service, opts ...Option) *Service {
	tmpRoot := filepath.Join(cfg.DataRoot, "tmp", "key-assets")
	s := &Service{
		db:          db,
		cfg:         cfg,
		secrets:     secrets,
		tasks:       taskSvc,
		exportDir:   filepath.Join(cfg.DataRoot, "tmp", "key-asset-exports"),
		importDir:   filepath.Join(tmpRoot, "imports"),
		importPlans: map[string]*importPlan{},
	}
	for _, opt := range opts {
		opt(s)
	}
	s.cleanupExpiredExports(context.Background(), time.Now().UTC())
	s.cleanupExpiredImportPlans(context.Background(), time.Now().UTC())
	s.startExportCleanup()
	return s
}

func (s *Service) exportDB() *sql.DB {
	if s.logDB != nil {
		return s.logDB
	}
	return s.db
}

func (s *Service) EnsureLegacySelfSignedMigrated(ctx context.Context) error {
	if _, err := orm.RawExec(ctx, s.db, `INSERT OR IGNORE INTO runtime_settings(key,value,updated_at) VALUES('key_assets_self_signed_migrated','',?)`, formatTime(time.Now().UTC())); err != nil {
		return err
	}
	var marker string
	if err := orm.New(s.db).From("runtime_settings").Select("value").Where("key = ?", "key_assets_self_signed_migrated").ScanValue(ctx, &marker); err != nil {
		return err
	}
	rows, err := orm.Raw(ctx, s.db, `SELECT id,parent_ca_id,kind,name,common_name,dns_names_json,ip_addresses_json,certificate_path,private_key_path,public_key_path,created_at,updated_at FROM self_signed_certificates ORDER BY kind,name`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type legacyRecord struct {
		ID           string
		ParentCAID   string
		Kind         string
		Name         string
		CommonName   string
		DNSJSON      string
		IPJSON       string
		CertPath     string
		KeyPath      string
		PublicPath   string
		CreatedAtRaw string
		UpdatedAtRaw string
	}
	records := []legacyRecord{}
	for rows.Next() {
		var rec legacyRecord
		if err := rows.Scan(&rec.ID, &rec.ParentCAID, &rec.Kind, &rec.Name, &rec.CommonName, &rec.DNSJSON, &rec.IPJSON, &rec.CertPath, &rec.KeyPath, &rec.PublicPath, &rec.CreatedAtRaw, &rec.UpdatedAtRaw); err != nil {
			return err
		}
		records = append(records, rec)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(records) == 0 {
		if marker != "done" {
			err = orm.New(s.db).From("runtime_settings").Where("key = ?", "key_assets_self_signed_migrated").UpdateColumns(ctx, map[string]any{"value": "done", "updated_at": formatTime(time.Now().UTC())})
		}
		return err
	}
	toCleanup := []string{}
	preparedAssets := []storedAsset{}
	for _, rec := range records {
		existing, err := s.getStoredAsset(ctx, rec.ID)
		if err == nil && existing.ID != "" {
			if rec.CertPath != "" {
				toCleanup = append(toCleanup, filepath.Dir(rec.CertPath))
			}
			continue
		}
		certPEM, err := os.ReadFile(rec.CertPath)
		if err != nil {
			return fmt.Errorf("self-signed asset %s certificate: %w", rec.ID, err)
		}
		keyPEM, err := os.ReadFile(rec.KeyPath)
		if err != nil {
			return fmt.Errorf("legacy self-signed asset %s private key: %w", rec.ID, err)
		}
		publicPEM, err := os.ReadFile(rec.PublicPath)
		if err != nil {
			return fmt.Errorf("legacy self-signed asset %s public key: %w", rec.ID, err)
		}
		var dnsNames, ipAddresses []string
		_ = json.Unmarshal([]byte(rec.DNSJSON), &dnsNames)
		_ = json.Unmarshal([]byte(rec.IPJSON), &ipAddresses)
		createdAt := parseTime(rec.CreatedAtRaw)
		if createdAt.IsZero() {
			createdAt = time.Now().UTC()
		}
		updatedAt := parseTime(rec.UpdatedAtRaw)
		if updatedAt.IsZero() {
			updatedAt = createdAt
		}
		privateKey, encodedPrivate, err := parsePrivateKeyPEM(string(keyPEM))
		if err != nil {
			return fmt.Errorf("legacy self-signed asset %s private key invalid: %w", rec.ID, err)
		}
		publicKeyText, publicKey, err := parsePublicKeyText(string(publicPEM))
		if err != nil {
			return fmt.Errorf("legacy self-signed asset %s public key invalid: %w", rec.ID, err)
		}
		if err := ensurePublicKeyMatches(privateKey.public, publicKey); err != nil {
			return fmt.Errorf("legacy self-signed asset %s key pair mismatch: %w", rec.ID, err)
		}
		cert, normalizedCertPEM, err := parseCertificatePEM(string(certPEM))
		if err != nil {
			return fmt.Errorf("legacy self-signed asset %s certificate invalid: %w", rec.ID, err)
		}
		if err := ensurePublicKeyMatches(privateKey.public, cert.PublicKey); err != nil {
			return fmt.Errorf("legacy self-signed asset %s certificate does not match key pair: %w", rec.ID, err)
		}
		assetType := TypeTLSCertificate
		if rec.Kind == "ca" {
			assetType = TypeCACertificate
			if !cert.IsCA {
				return panelerr.Validation("key_asset_ca_invalid", "Legacy self-signed CA certificate is invalid")
			}
		}
		stored := storedAsset{
			Asset: Asset{
				ID:            rec.ID,
				Type:          assetType,
				Name:          rec.Name,
				ParentAssetID: strings.TrimSpace(rec.ParentCAID),
				Algorithm:     privateKey.algorithm,
				KeySize:       privateKey.keySize,
				CommonName:    rec.CommonName,
				DNSNames:      dnsNames,
				IPAddresses:   ipAddresses,
				Fingerprint:   certificateFingerprint(cert),
				PublicKey:     publicKeyText,
				Metadata:      map[string]any{"legacySource": "self_signed"},
				NotBefore:     cert.NotBefore,
				NotAfter:      cert.NotAfter,
				CreatedAt:     createdAt,
				UpdatedAt:     updatedAt,
			},
			certificateText:      string(normalizedCertPEM),
			privateKeyCiphertext: string(encodedPrivate),
		}
		preparedAssets = append(preparedAssets, stored)
		toCleanup = append(toCleanup, filepath.Dir(rec.CertPath))
	}
	if err := orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		for _, asset := range preparedAssets {
			exists, err := orm.New(tx).From("key_assets").Where("id = ?", asset.ID).Exists(ctx)
			if err != nil {
				return err
			}
			if exists {
				continue
			}
			if err := s.insertAssetTx(ctx, tx, asset); err != nil {
				return err
			}
		}
		return orm.New(tx).From("runtime_settings").Where("key = ?", "key_assets_self_signed_migrated").UpdateColumns(ctx, map[string]any{"value": "done", "updated_at": formatTime(time.Now().UTC())})
	}); err != nil {
		return err
	}
	for _, dir := range toCleanup {
		if dir == "" {
			continue
		}
		_ = os.RemoveAll(dir)
	}
	return nil
}

func (s *Service) List(ctx context.Context) ([]Asset, error) {
	rows, err := orm.Raw(ctx, s.db, `SELECT `+assetColumns+` FROM key_assets WHERE `+userVisibleAssetsFilter+` ORDER BY type,name`)
	if err != nil {
		return nil, err
	}
	storedAssets := []storedAsset{}
	for rows.Next() {
		stored, err := scanStoredAsset(rows)
		if err != nil {
			_ = rows.Close()
			return nil, err
		}
		storedAssets = append(storedAssets, stored)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	references, err := s.assetReferences(ctx)
	if err != nil {
		return nil, err
	}
	childCounts, err := s.childCounts(ctx)
	if err != nil {
		return nil, err
	}
	assets := []Asset{}
	for _, stored := range storedAssets {
		assets = append(assets, decorateAsset(stored.Asset, references[stored.ID], childCounts[stored.ID]))
	}
	return assets, nil
}

func (s *Service) ListSummaries(ctx context.Context) ([]Asset, error) {
	rows, err := orm.Raw(ctx, s.db, `SELECT id,type,name,parent_asset_id,algorithm,key_size,common_name,dns_names_json,ip_addresses_json,fingerprint,
		CASE WHEN public_key<>'' THEN 1 ELSE 0 END,COALESCE(not_before,''),COALESCE(not_after,''),created_at,updated_at FROM key_assets WHERE `+userVisibleAssetsFilter+` ORDER BY type,name,id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	assets := []Asset{}
	for rows.Next() {
		var asset Asset
		var dnsRaw, ipRaw, notBefore, notAfter, createdAt, updatedAt string
		var hasPublic int
		if err := rows.Scan(&asset.ID, &asset.Type, &asset.Name, &asset.ParentAssetID, &asset.Algorithm, &asset.KeySize, &asset.CommonName, &dnsRaw, &ipRaw, &asset.Fingerprint, &hasPublic, &notBefore, &notAfter, &createdAt, &updatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(dnsRaw), &asset.DNSNames)
		_ = json.Unmarshal([]byte(ipRaw), &asset.IPAddresses)
		if asset.DNSNames == nil {
			asset.DNSNames = []string{}
		}
		if asset.IPAddresses == nil {
			asset.IPAddresses = []string{}
		}
		if hasPublic == 1 {
			asset.PublicKey = "present"
		}
		asset.NotBefore, _ = time.Parse(time.RFC3339Nano, notBefore)
		asset.NotAfter, _ = time.Parse(time.RFC3339Nano, notAfter)
		asset.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdAt)
		asset.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedAt)
		assets = append(assets, asset)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	counts, err := s.childCounts(ctx)
	if err != nil {
		return nil, err
	}
	references, err := s.assetReferences(ctx)
	if err != nil {
		return nil, err
	}
	for i := range assets {
		assets[i] = decorateAsset(assets[i], references[assets[i].ID], counts[assets[i].ID])
	}
	return assets, nil
}

func (s *Service) ListSummaryPage(ctx context.Context, page, pageSize int, query string) (httpx.ListPage[Asset], error) {
	return s.listSummaryPage(ctx, page, pageSize, query, nil)
}

func (s *Service) ListSummaryPageByTypes(ctx context.Context, page, pageSize int, query string, types []string) (httpx.ListPage[Asset], error) {
	return s.listSummaryPage(ctx, page, pageSize, query, types)
}

// ListTLSCertificates returns all complete TLS assets that can be activated by
// the public Panel HTTPS listener. Selection is never filtered by a domain.
func (s *Service) ListTLSCertificates(ctx context.Context) ([]Asset, error) {
	domain, _, err := s.panelTLSSelection(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := s.EnsurePanelTLSAssets(ctx, domain); err != nil {
		return nil, err
	}
	rows, err := orm.Raw(ctx, s.db, `SELECT `+assetColumns+` FROM key_assets WHERE type=? AND
		COALESCE(json_extract(metadata_json,'$.systemScope'),'') <> 'agent_tls'
		ORDER BY name,id`, TypeTLSCertificate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var storedAssets []storedAsset
	for rows.Next() {
		stored, err := scanStoredAsset(rows)
		if err != nil {
			return nil, err
		}
		storedAssets = append(storedAssets, stored)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	assets := make([]Asset, 0, len(storedAssets))
	for _, stored := range storedAssets {
		certificatePEM, err := s.panelTLSCertificateChain(ctx, stored)
		if err != nil {
			continue
		}
		privateKeyPEM, err := s.panelTLSPrivateKeyPEM(stored)
		if err != nil {
			continue
		}
		pair, err := tls.X509KeyPair(certificatePEM, privateKeyPEM)
		if err != nil || paneltls.ValidateListenerCertificate(pair, "") != nil {
			continue
		}
		assets = append(assets, stored.Asset)
	}
	return assets, nil
}

func (s *Service) listSummaryPage(ctx context.Context, page, pageSize int, query string, types []string) (httpx.ListPage[Asset], error) {
	filter := userVisibleAssetsFilter
	args := []any{}
	if len(types) > 0 {
		filter += " AND type IN (" + strings.TrimSuffix(strings.Repeat("?,", len(types)), ",") + ")"
		for _, assetType := range types {
			args = append(args, assetType)
		}
	}
	if query != "" {
		filter += " AND (name LIKE ? ESCAPE '\\' OR common_name LIKE ? ESCAPE '\\' OR fingerprint LIKE ? ESCAPE '\\')"
		term := orm.LikeEscaped(query)
		args = append(args, term, term, term)
	}
	countQuery := orm.New(s.db).From("key_assets").Where(userVisibleAssetsFilter)
	if len(types) > 0 {
		countQuery.AndIn("type", types)
	}
	if query != "" {
		term := orm.LikeEscaped(query)
		countQuery.WhereGroup(func(c *orm.Condition) {
			c.Where("name LIKE ? ESCAPE '\\'", term)
			c.Or("common_name LIKE ? ESCAPE '\\'", term)
			c.Or("fingerprint LIKE ? ESCAPE '\\'", term)
		})
	}
	total64, err := countQuery.Count(ctx)
	if err != nil {
		return httpx.ListPage[Asset]{}, err
	}
	total := int(total64)
	listArgs := append(append([]any{}, args...), pageSize, (page-1)*pageSize)
	rows, err := orm.Raw(ctx, s.db, `SELECT id,type,name,parent_asset_id,algorithm,key_size,common_name,dns_names_json,ip_addresses_json,fingerprint,
		CASE WHEN public_key<>'' THEN 1 ELSE 0 END,COALESCE(not_before,''),COALESCE(not_after,''),created_at,updated_at FROM key_assets WHERE `+filter+` ORDER BY type,name,id LIMIT ? OFFSET ?`, listArgs...)
	if err != nil {
		return httpx.ListPage[Asset]{}, err
	}
	defer rows.Close()
	items := []Asset{}
	for rows.Next() {
		var asset Asset
		var dnsRaw, ipRaw, notBefore, notAfter, createdAt, updatedAt string
		var hasPublic int
		if err := rows.Scan(&asset.ID, &asset.Type, &asset.Name, &asset.ParentAssetID, &asset.Algorithm, &asset.KeySize, &asset.CommonName, &dnsRaw, &ipRaw, &asset.Fingerprint, &hasPublic, &notBefore, &notAfter, &createdAt, &updatedAt); err != nil {
			return httpx.ListPage[Asset]{}, err
		}
		_ = json.Unmarshal([]byte(dnsRaw), &asset.DNSNames)
		_ = json.Unmarshal([]byte(ipRaw), &asset.IPAddresses)
		if asset.DNSNames == nil {
			asset.DNSNames = []string{}
		}
		if asset.IPAddresses == nil {
			asset.IPAddresses = []string{}
		}
		if hasPublic == 1 {
			asset.PublicKey = "present"
		}
		asset.NotBefore, _ = time.Parse(time.RFC3339Nano, notBefore)
		asset.NotAfter, _ = time.Parse(time.RFC3339Nano, notAfter)
		asset.CreatedAt, _ = time.Parse(time.RFC3339Nano, createdAt)
		asset.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updatedAt)
		items = append(items, asset)
	}
	if err := rows.Err(); err != nil {
		return httpx.ListPage[Asset]{}, err
	}
	if len(items) > 0 {
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(items)), ",")
		ids := make([]any, len(items))
		for i := range items {
			ids[i] = items[i].ID
		}
		countRows, err := orm.Raw(ctx, s.db, `SELECT parent_asset_id,COUNT(*) FROM key_assets WHERE parent_asset_id IN (`+placeholders+`) GROUP BY parent_asset_id`, ids...)
		if err != nil {
			return httpx.ListPage[Asset]{}, err
		}
		counts := map[string]int{}
		for countRows.Next() {
			var id string
			var count int
			if err := countRows.Scan(&id, &count); err != nil {
				countRows.Close()
				return httpx.ListPage[Asset]{}, err
			}
			counts[id] = count
		}
		if err := countRows.Close(); err != nil {
			return httpx.ListPage[Asset]{}, err
		}
		if err := countRows.Err(); err != nil {
			return httpx.ListPage[Asset]{}, err
		}
		// KAS-LIST-001: list summaries omit reference objects, but InUse /
		// referenceCount / canDelete still require the same citation map as List/Get.
		references, err := s.assetReferences(ctx)
		if err != nil {
			return httpx.ListPage[Asset]{}, err
		}
		for i := range items {
			items[i] = decorateAsset(items[i], references[items[i].ID], counts[items[i].ID])
		}
	}
	return httpx.ListPage[Asset]{Items: items, Total: total, Page: page, PageSize: pageSize}, nil
}

func (s *Service) Get(ctx context.Context, assetID string) (Asset, error) {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return Asset{}, err
	}
	references, err := s.assetReferences(ctx)
	if err != nil {
		return Asset{}, err
	}
	childCounts, err := s.childCounts(ctx)
	if err != nil {
		return Asset{}, err
	}
	return decorateAsset(stored.Asset, references[assetID], childCounts[assetID]), nil
}

func (s *Service) AssetType(ctx context.Context, assetID string) (string, error) {
	asset, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return "", err
	}
	return asset.Type, nil
}

func (s *Service) CreateCA(ctx context.Context, in CreateCARequest) (Asset, error) {
	name := strings.TrimSpace(in.Name)
	commonName := strings.TrimSpace(in.CommonName)
	if name == "" || commonName == "" {
		return Asset{}, panelerr.Validation("key_asset_type_invalid", "CA name and common name are required")
	}
	validityDays := in.ValidityDays
	if validityDays <= 0 {
		if in.Years > 0 {
			validityDays = in.Years * 365
		} else {
			validityDays = 3650
		}
	}
	key, err := generateKeyMaterial(in.Algorithm, in.KeySize)
	if err != nil {
		return Asset{}, err
	}
	privateKeyPEM, err := marshalPrivateKeyPEM(key.private)
	if err != nil {
		return Asset{}, err
	}
	template, err := newCertificateTemplate(commonName, time.Now().UTC().Add(-time.Hour), time.Now().UTC().Add(time.Duration(validityDays)*24*time.Hour), true, nil, nil)
	if err != nil {
		return Asset{}, err
	}
	certificatePEM, err := generateCertificate(template, template, key.public, key.private)
	if err != nil {
		return Asset{}, err
	}
	cert, normalizedCertPEM, err := parseCertificatePEM(string(certificatePEM))
	if err != nil {
		return Asset{}, err
	}
	material, err := buildCertificateMaterial(cert, normalizedCertPEM, key, privateKeyPEM)
	if err != nil {
		return Asset{}, err
	}
	asset := storedAsset{
		Asset: Asset{
			ID:          id.New("ca"),
			Type:        TypeCACertificate,
			Name:        name,
			Algorithm:   key.algorithm,
			KeySize:     key.keySize,
			CommonName:  commonName,
			Fingerprint: certificateFingerprint(cert),
			PublicKey:   publicKeyDisplayForCertificate(material.publicKeyPEM),
			Metadata:    map[string]any{"origin": "generated"},
			NotBefore:   cert.NotBefore,
			NotAfter:    cert.NotAfter,
			CreatedAt:   time.Now().UTC(),
			UpdatedAt:   time.Now().UTC(),
		},
		certificateText:      string(material.certificatePEM),
		privateKeyCiphertext: string(material.privateKeyPEM),
	}
	if err := s.insertAsset(ctx, asset); err != nil {
		return Asset{}, err
	}
	return s.Get(ctx, asset.ID)
}

func (s *Service) CreateTLS(ctx context.Context, in CreateTLSRequest) (Asset, error) {
	parentID := firstNonEmpty(in.CAID, in.ParentAssetID)
	parent, err := s.getStoredAsset(ctx, parentID)
	if err != nil {
		return Asset{}, err
	}
	if parent.Type != TypeCACertificate {
		return Asset{}, panelerr.Validation("key_asset_ca_invalid", "Selected parent asset is not a CA certificate")
	}
	if isSystemManagedAsset(parent.Asset) {
		return Asset{}, systemAssetMutationError()
	}
	dnsNames := normalizeDNSNames(in.DNSNames)
	ipStrings, ips, err := parseIPs(in.IPAddresses)
	if err != nil {
		return Asset{}, err
	}
	if len(dnsNames) == 0 && len(ipStrings) == 0 {
		return Asset{}, panelerr.Validation("key_asset_type_invalid", "TLS certificate requires at least one DNS name or IP address")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = defaultTLSCommonName("", dnsNames, ipStrings)
	}
	commonName := strings.TrimSpace(in.CommonName)
	if commonName == "" {
		commonName = defaultTLSCommonName(name, dnsNames, ipStrings)
	}
	key, err := generateKeyMaterial(in.Algorithm, in.KeySize)
	if err != nil {
		return Asset{}, err
	}
	privateKeyPEM, err := marshalPrivateKeyPEM(key.private)
	if err != nil {
		return Asset{}, err
	}
	parentCert, err := parent.certificate()
	if err != nil {
		return Asset{}, err
	}
	parentPrivateKey, err := s.decryptPrivateKey(parent)
	if err != nil {
		return Asset{}, err
	}
	validityDays := in.ValidityDays
	if validityDays <= 0 {
		if in.Days > 0 {
			validityDays = in.Days
		} else {
			validityDays = 365
		}
	}
	template, err := newCertificateTemplate(commonName, time.Now().UTC().Add(-time.Hour), time.Now().UTC().Add(time.Duration(validityDays)*24*time.Hour), false, dnsNames, ips)
	if err != nil {
		return Asset{}, err
	}
	certificatePEM, err := generateCertificate(template, parentCert, key.public, parentPrivateKey)
	if err != nil {
		return Asset{}, err
	}
	cert, normalizedCertPEM, err := parseCertificatePEM(string(certificatePEM))
	if err != nil {
		return Asset{}, err
	}
	material, err := buildCertificateMaterial(cert, normalizedCertPEM, key, privateKeyPEM)
	if err != nil {
		return Asset{}, err
	}
	asset := storedAsset{
		Asset: Asset{
			ID:            id.New("cert"),
			Type:          TypeTLSCertificate,
			Name:          name,
			ParentAssetID: parent.ID,
			Algorithm:     key.algorithm,
			KeySize:       key.keySize,
			CommonName:    commonName,
			DNSNames:      dnsNames,
			IPAddresses:   ipStrings,
			Fingerprint:   certificateFingerprint(cert),
			PublicKey:     publicKeyDisplayForCertificate(material.publicKeyPEM),
			Metadata:      map[string]any{"origin": "generated"},
			NotBefore:     cert.NotBefore,
			NotAfter:      cert.NotAfter,
			CreatedAt:     time.Now().UTC(),
			UpdatedAt:     time.Now().UTC(),
		},
		certificateText:      string(material.certificatePEM),
		privateKeyCiphertext: string(material.privateKeyPEM),
	}
	if err := s.insertAsset(ctx, asset); err != nil {
		return Asset{}, err
	}
	return s.Get(ctx, asset.ID)
}

func (s *Service) GenerateSSH(ctx context.Context, in GenerateSSHRequest) (Asset, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return Asset{}, panelerr.Validation("key_asset_type_invalid", "SSH key pair name is required")
	}
	key, err := generateKeyMaterial(in.Algorithm, in.KeySize)
	if err != nil {
		return Asset{}, err
	}
	privateKeyPEM, err := marshalPrivateKeyPEM(key.private)
	if err != nil {
		return Asset{}, err
	}
	material, err := buildSSHMaterial(key, privateKeyPEM, in.Comment)
	if err != nil {
		return Asset{}, err
	}
	sshPublic, _, _, _, err := ssh.ParseAuthorizedKey([]byte(material.publicKeyText))
	if err != nil {
		return Asset{}, err
	}
	asset := storedAsset{
		Asset: Asset{
			ID:          id.New("ssh"),
			Type:        TypeSSHKeyPair,
			Name:        name,
			Algorithm:   key.algorithm,
			KeySize:     key.keySize,
			Fingerprint: sshFingerprint(sshPublic),
			PublicKey:   strings.TrimSpace(material.publicKeyText),
			Metadata:    map[string]any{"origin": "generated"},
			CreatedAt:   time.Now().UTC(),
			UpdatedAt:   time.Now().UTC(),
		},
		privateKeyCiphertext: string(material.privateKeyPEM),
	}
	if err := s.insertAsset(ctx, asset); err != nil {
		return Asset{}, err
	}
	return s.Get(ctx, asset.ID)
}

func (s *Service) Import(ctx context.Context, in ImportRequest) (Asset, error) {
	stored, err := s.prepareImportedAsset(ctx, in, "")
	if err != nil {
		return Asset{}, err
	}
	stored.Asset.ID = id.New(importIDPrefix(stored.Type))
	stored.Asset.CreatedAt = time.Now().UTC()
	stored.Asset.UpdatedAt = stored.Asset.CreatedAt
	if err := s.insertAsset(ctx, stored); err != nil {
		return Asset{}, err
	}
	return s.Get(ctx, stored.ID)
}

// UpsertACMETLS stores an ACME-issued certificate and its private key in the
// same encrypted certificate-material store used by all other TLS assets.
// The ID is stable so existing certificate references remain valid on renew.
func (s *Service) UpsertACMETLS(ctx context.Context, in ACMETLSAssetInput) (Asset, error) {
	stored, err := s.prepareImportedAsset(ctx, ImportRequest{
		Type:           TypeTLSCertificate,
		Name:           in.Name,
		CertificatePEM: in.CertificatePEM,
		PrivateKeyPEM:  in.PrivateKeyPEM,
	}, strings.TrimSpace(in.AssetID))
	if err != nil {
		return Asset{}, err
	}
	if strings.TrimSpace(stored.ID) == "" {
		return Asset{}, panelerr.Validation("key_asset_type_invalid", "ACME certificate asset ID is required")
	}
	stored.Metadata = map[string]any{"origin": "acme", "certificateId": strings.TrimSpace(in.CertificateID)}
	stored.CreatedAt = time.Now().UTC()
	if existing, err := s.getStoredAsset(ctx, stored.ID); err == nil {
		// Keep the internal name stable across renewals, even if the lifecycle
		// record's display name changes later.
		stored.Name = existing.Name
		stored.CreatedAt = existing.CreatedAt
		stored.UpdatedAt = time.Now().UTC()
		if err := s.updateAsset(ctx, stored); err != nil {
			return Asset{}, err
		}
	} else if isNotFoundError(err) {
		// Certificate names are not unique in the ACME lifecycle table, while
		// key asset names are. Resolve a collision without changing the name
		// shown by the certificate workflow.
		if existingByName, nameErr := s.getStoredAssetByName(ctx, stored.Name); nameErr == nil && existingByName.ID != stored.ID {
			stored.Name = "acme-" + stored.ID
		} else if nameErr != nil && !isNotFoundError(nameErr) {
			return Asset{}, nameErr
		}
		stored.UpdatedAt = stored.CreatedAt
		if err := s.insertAsset(ctx, stored); err != nil {
			return Asset{}, err
		}
	} else {
		return Asset{}, err
	}
	return s.Get(ctx, stored.ID)
}

func (s *Service) Delete(ctx context.Context, assetID string) error {
	return s.delete(ctx, assetID, false)
}

// DeleteACMETLS removes an ACME-owned TLS asset as part of deleting its
// certificate lifecycle record. It is intentionally separate from the public
// key-asset delete path so ACME assets cannot be mutated through that API.
func (s *Service) DeleteACMETLS(ctx context.Context, assetID string) error {
	return s.delete(ctx, assetID, true)
}

func (s *Service) delete(ctx context.Context, assetID string, allowACME bool) error {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return err
	}
	if isACMEAsset(stored.Asset) && !allowACME {
		return panelerr.NotFound("key asset")
	}
	if allowACME && !isACMEAsset(stored.Asset) {
		return panelerr.NotFound("key asset")
	}
	if isSystemManagedAsset(stored.Asset) {
		return systemAssetMutationError()
	}
	if stored.Type == TypeCACertificate {
		children, err := orm.New(s.db).From("key_assets").Where("parent_asset_id = ?", assetID).Count(ctx)
		if err != nil {
			return err
		}
		if children > 0 {
			return panelerr.Conflict("key_asset_ca_has_children", "Certificate authority still has child certificates")
		}
	}
	references, err := s.assetReferences(ctx)
	if err != nil {
		return err
	}
	if len(references[assetID]) > 0 {
		return panelerr.Conflict("key_asset_in_use", "Key asset is still used by an application or reverse proxy")
	}
	return orm.New(s.db).From("key_assets").Where("id = ?", assetID).Delete(ctx)
}

func (s *Service) ReissueTLS(ctx context.Context, assetID string) (ReissueResult, error) {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return ReissueResult{}, err
	}
	if err := validateTLSReissueAsset(stored); err != nil {
		return ReissueResult{}, err
	}
	parent, err := s.getStoredAsset(ctx, stored.ParentAssetID)
	if err != nil {
		return ReissueResult{}, err
	}
	if isSystemManagedAsset(parent.Asset) {
		return ReissueResult{}, systemAssetMutationError()
	}
	asset, err := s.Get(ctx, stored.ID)
	if err != nil {
		return ReissueResult{}, err
	}
	task, err := s.queueAssetTask(ctx, TaskTypeTLSReissue, stored.ID, "Reissuing TLS certificate "+stored.Name, "")
	if err != nil {
		return ReissueResult{}, err
	}
	return ReissueResult{Asset: asset, TaskID: task.ID}, nil
}

func validateTLSReissueAsset(stored storedAsset) error {
	if isSystemManagedAsset(stored.Asset) {
		return systemAssetMutationError()
	}
	if isACMEAsset(stored.Asset) {
		return panelerr.NotFound("key asset")
	}
	if stored.Type != TypeTLSCertificate {
		return panelerr.Validation("key_asset_type_invalid", "Only TLS certificates can be reissued")
	}
	if strings.TrimSpace(stored.ParentAssetID) == "" {
		return panelerr.Validation("key_asset_ca_required", "Standalone TLS certificates cannot be reissued without a CA")
	}
	return nil
}

func (s *Service) executeTLSReissue(ctx context.Context, assetID string) (string, error) {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return "", err
	}
	if err := validateTLSReissueAsset(stored); err != nil {
		return "", err
	}
	parent, err := s.getStoredAsset(ctx, stored.ParentAssetID)
	if err != nil {
		return "", err
	}
	if isSystemManagedAsset(parent.Asset) {
		return "", systemAssetMutationError()
	}
	parentCert, err := parent.certificate()
	if err != nil {
		return "", err
	}
	parentPrivateKey, err := s.decryptPrivateKey(parent)
	if err != nil {
		return "", err
	}
	key, err := generateKeyMaterial(stored.Algorithm, stored.KeySize)
	if err != nil {
		return "", err
	}
	privateKeyPEM, err := marshalPrivateKeyPEM(key.private)
	if err != nil {
		return "", err
	}
	_, ips, err := parseIPs(stored.IPAddresses)
	if err != nil {
		return "", err
	}
	duration := stored.NotAfter.Sub(stored.NotBefore)
	if duration <= 0 {
		duration = 365 * 24 * time.Hour
	}
	template, err := newCertificateTemplate(stored.CommonName, time.Now().UTC().Add(-time.Hour), time.Now().UTC().Add(duration), false, stored.DNSNames, ips)
	if err != nil {
		return "", err
	}
	certificatePEM, err := generateCertificate(template, parentCert, key.public, parentPrivateKey)
	if err != nil {
		return "", err
	}
	cert, normalizedCertPEM, err := parseCertificatePEM(string(certificatePEM))
	if err != nil {
		return "", err
	}
	publicKeyPEM, err := marshalPublicKeyPEM(key.public)
	if err != nil {
		return "", err
	}
	stored.PublicKey = string(publicKeyPEM)
	stored.Fingerprint = certificateFingerprint(cert)
	stored.NotBefore = cert.NotBefore
	stored.NotAfter = cert.NotAfter
	stored.UpdatedAt = time.Now().UTC()
	stored.certificateText = string(normalizedCertPEM)
	stored.privateKeyCiphertext = string(privateKeyPEM)
	if err := s.updateAsset(ctx, stored); err != nil {
		return "", err
	}
	if err := s.refreshApplications(ctx); err != nil {
		return "", err
	}
	return "Reissued TLS certificate " + stored.Name, nil
}

func (s *Service) RegenerateSSH(ctx context.Context, assetID string) (RegenerateResult, error) {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return RegenerateResult{}, err
	}
	if err := validateSSHRegenerateAsset(stored); err != nil {
		return RegenerateResult{}, err
	}
	asset, err := s.Get(ctx, stored.ID)
	if err != nil {
		return RegenerateResult{}, err
	}
	task, err := s.queueAssetTask(ctx, TaskTypeSSHRegenerate, stored.ID, "Regenerating SSH key pair "+stored.Name, "")
	if err != nil {
		return RegenerateResult{}, err
	}
	return RegenerateResult{Asset: asset, TaskID: task.ID}, nil
}

func validateSSHRegenerateAsset(stored storedAsset) error {
	if isSystemManagedAsset(stored.Asset) {
		return systemAssetMutationError()
	}
	if stored.Type != TypeSSHKeyPair {
		return panelerr.Validation("key_asset_type_invalid", "Only SSH key pairs can be regenerated")
	}
	return nil
}

func (s *Service) executeSSHRegenerate(ctx context.Context, assetID string) (string, error) {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return "", err
	}
	if err := validateSSHRegenerateAsset(stored); err != nil {
		return "", err
	}
	key, err := generateKeyMaterial(stored.Algorithm, stored.KeySize)
	if err != nil {
		return "", err
	}
	privateKeyPEM, err := marshalPrivateKeyPEM(key.private)
	if err != nil {
		return "", err
	}
	material, err := buildSSHMaterial(key, privateKeyPEM, "")
	if err != nil {
		return "", err
	}
	sshPublic, _, _, _, err := ssh.ParseAuthorizedKey([]byte(material.publicKeyText))
	if err != nil {
		return "", err
	}
	stored.PublicKey = strings.TrimSpace(material.publicKeyText)
	stored.Fingerprint = sshFingerprint(sshPublic)
	stored.UpdatedAt = time.Now().UTC()
	stored.privateKeyCiphertext = string(material.privateKeyPEM)
	if err := s.updateAsset(ctx, stored); err != nil {
		return "", err
	}
	if err := s.refreshApplications(ctx); err != nil {
		return "", err
	}
	return "Regenerated SSH key pair " + stored.Name, nil
}

type AssetSecret struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Type           string `json:"type"`
	CertificatePEM string `json:"certificatePem,omitempty"`
	PrivateKeyPEM  string `json:"privateKeyPem,omitempty"`
	PublicKey      string `json:"publicKey,omitempty"`
}

func (s *Service) RevealSecret(ctx context.Context, assetID string) (AssetSecret, error) {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return AssetSecret{}, err
	}
	if isSystemManagedAsset(stored.Asset) || isACMEAsset(stored.Asset) {
		return AssetSecret{}, panelerr.NotFound("key asset")
	}
	out := AssetSecret{
		ID:             stored.ID,
		Name:           stored.Name,
		Type:           stored.Type,
		CertificatePEM: stored.certificateText,
		PublicKey:      stored.PublicKey,
	}
	if strings.TrimSpace(stored.privateKeyCiphertext) != "" {
		privateKeyPEM, err := s.decryptPrivateKeyPEM(stored)
		if err != nil {
			return AssetSecret{}, err
		}
		out.PrivateKeyPEM = string(privateKeyPEM)
	}
	return out, nil
}

func (s *Service) ReadFile(ctx context.Context, assetID, kind string) ([]byte, string, error) {
	stored, err := s.getStoredAsset(ctx, assetID)
	if err != nil {
		return nil, "", err
	}
	if isSystemManagedAsset(stored.Asset) {
		return nil, "", panelerr.NotFound("key asset file")
	}
	kind = strings.TrimSpace(kind)
	switch stored.Type {
	case TypeCACertificate, TypeTLSCertificate:
		switch kind {
		case "certificate":
			return []byte(stored.certificateText), certificateFileName(stored.Asset, kind), nil
		case "private_key":
			privateKeyPEM, err := s.decryptPrivateKeyPEM(stored)
			return privateKeyPEM, certificateFileName(stored.Asset, kind), err
		case "public_key":
			return []byte(stored.PublicKey), certificateFileName(stored.Asset, kind), nil
		}
	case TypeSSHKeyPair:
		switch kind {
		case "private_key":
			privateKeyPEM, err := s.decryptPrivateKeyPEM(stored)
			return privateKeyPEM, certificateFileName(stored.Asset, kind), err
		case "ssh_public_key", "public_key":
			return []byte(strings.TrimSpace(stored.PublicKey) + "\n"), certificateFileName(stored.Asset, "public_key"), nil
		}
	}
	return nil, "", panelerr.Validation("panel_file_kind_invalid", "Key asset file kind is invalid")
}

func (s *Service) InternalFileCatalog(ctx context.Context) ([]applications.PanelFileDefinition, error) {
	assets, err := s.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]applications.PanelFileDefinition, 0, len(assets)*3)
	for _, asset := range assets {
		if isSystemManagedAsset(asset) || isACMEAsset(asset) {
			continue
		}
		for _, kind := range fileKindsForAsset(asset.Type) {
			out = append(out, applications.PanelFileDefinition{
				ID:           asset.ID + ":" + kind,
				ResourceID:   asset.ID,
				ResourceType: "key_asset",
				Name:         asset.Name,
				Kind:         kind,
				Source:       "key_asset:" + asset.ID + ":" + kind,
			})
		}
	}
	return out, nil
}

func (s *Service) OpenInternalFile(ctx context.Context, source string) (io.ReadCloser, applications.InternalFileInfo, error) {
	assetID, kind, err := parseInternalFileSource(source)
	if err != nil {
		return nil, applications.InternalFileInfo{}, err
	}
	asset, err := s.Get(ctx, assetID)
	if err != nil {
		return nil, applications.InternalFileInfo{}, err
	}
	if isSystemManagedAsset(asset) {
		return nil, applications.InternalFileInfo{}, panelerr.NotFound("internal key asset file")
	}
	content, filename, err := s.ReadFile(ctx, assetID, kind)
	if err != nil {
		return nil, applications.InternalFileInfo{}, err
	}
	return io.NopCloser(bytes.NewReader(content)), applications.InternalFileInfo{
		Name: filename,
		Mode: panelFileMode(kind),
		Size: int64(len(content)),
	}, nil
}

func (s *Service) ReverseProxyCertificates(ctx context.Context) ([]proxycert.Certificate, error) {
	rows, err := orm.Raw(ctx, s.db, `SELECT `+assetColumns+` FROM key_assets WHERE type=? AND `+userVisibleAssetsFilter+` ORDER BY name`, TypeTLSCertificate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []proxycert.Certificate{}
	for rows.Next() {
		stored, err := scanStoredAsset(rows)
		if err != nil {
			return nil, err
		}
		privateKeyPEM, err := s.decryptPrivateKeyPEM(stored)
		if err != nil {
			return nil, err
		}
		domains := append([]string(nil), stored.DNSNames...)
		domains = append(domains, stored.IPAddresses...)
		out = append(out, proxycert.Certificate{
			ID:             stored.ID,
			Name:           stored.Name,
			Source:         "self_signed_certificate",
			Domains:        domains,
			CertificatePEM: stored.certificateText,
			PrivateKeyPEM:  string(privateKeyPEM),
		})
	}
	return out, rows.Err()
}

const (
	exportPasswordAssetID = "key_asset_export"
	exportPasswordField   = "archive_password"
)

type exportTaskParams struct {
	AssetIDs           []string `json:"assetIds"`
	PasswordCiphertext string   `json:"passwordCiphertext"`
}

func (s *Service) CreateExport(ctx context.Context, in ExportRequest) (ExportResult, error) {
	if strings.TrimSpace(in.Password) == "" || len(in.Password) < 12 {
		return ExportResult{}, panelerr.Validation("key_asset_archive_password_invalid", "Archive password is invalid")
	}
	assetIDs, err := s.prepareExportAssetIDs(ctx, in.AssetIDs)
	if err != nil {
		return ExportResult{}, err
	}
	if s.secrets == nil {
		return ExportResult{}, panelerr.Validation("task_service_unavailable", "Key asset secret store is unavailable")
	}
	ciphertext, err := s.secrets.Encrypt(exportPasswordAssetID, exportPasswordAssetID, exportPasswordField, []byte(in.Password))
	if err != nil {
		return ExportResult{}, err
	}
	params, err := json.Marshal(exportTaskParams{AssetIDs: assetIDs, PasswordCiphertext: ciphertext})
	if err != nil {
		return ExportResult{}, err
	}
	task, err := s.queueAssetTask(ctx, TaskTypeExport, "", "Exporting key assets", string(params))
	if err != nil {
		return ExportResult{}, err
	}
	return ExportResult{TaskID: task.ID}, nil
}

func (s *Service) prepareExportAssetIDs(ctx context.Context, ids []string) ([]string, error) {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(ids))
	for _, assetID := range ids {
		assetID = strings.TrimSpace(assetID)
		if assetID == "" {
			continue
		}
		if _, ok := seen[assetID]; ok {
			continue
		}
		seen[assetID] = struct{}{}
		stored, err := s.getStoredAsset(ctx, assetID)
		if err != nil {
			return nil, err
		}
		if isSystemManagedAsset(stored.Asset) {
			return nil, systemAssetMutationError()
		}
		if isACMEAsset(stored.Asset) {
			return nil, panelerr.NotFound("key asset")
		}
		out = append(out, assetID)
	}
	return out, nil
}

func (s *Service) executeExport(ctx context.Context, taskID string, assetIDs []string, password string) error {
	payload := archivePayload{Assets: []archiveAsset{}}
	for _, assetID := range assetIDs {
		stored, err := s.getStoredAsset(ctx, assetID)
		if err != nil {
			return err
		}
		if isSystemManagedAsset(stored.Asset) {
			return systemAssetMutationError()
		}
		if isACMEAsset(stored.Asset) {
			return panelerr.NotFound("key asset")
		}
		privateKeyPEM, err := s.decryptPrivateKeyPEM(stored)
		if err != nil {
			return err
		}
		payload.Assets = append(payload.Assets, archiveAsset{
			ID:             stored.ID,
			Type:           stored.Type,
			Name:           stored.Name,
			ParentAssetID:  stored.ParentAssetID,
			Algorithm:      stored.Algorithm,
			KeySize:        stored.KeySize,
			CommonName:     stored.CommonName,
			DNSNames:       append([]string(nil), stored.DNSNames...),
			IPAddresses:    append([]string(nil), stored.IPAddresses...),
			Metadata:       cloneMetadata(stored.Metadata),
			CertificatePEM: stored.certificateText,
			PrivateKeyPEM:  string(privateKeyPEM),
			PublicKey:      stored.PublicKey,
		})
	}
	sort.Slice(payload.Assets, func(i, j int) bool { return payload.Assets[i].ID < payload.Assets[j].ID })
	archiveBytes, err := encryptArchive(password, payload)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.exportDir, 0o700); err != nil {
		return err
	}
	filename := taskID + ".panel-key-assets"
	filePath := filepath.Join(s.exportDir, filename)
	if err := os.WriteFile(filePath, archiveBytes, 0o600); err != nil {
		return err
	}
	now := time.Now().UTC()
	expiresAt := now.Add(30 * time.Minute)
	_, err = orm.RawExec(ctx, s.exportDB(), `INSERT INTO key_asset_exports(task_id,filename,file_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?)
		ON CONFLICT(task_id) DO UPDATE SET filename=excluded.filename,file_path=excluded.file_path,expires_at=excluded.expires_at,updated_at=excluded.updated_at`,
		taskID, filename, filePath, formatTime(expiresAt), formatTime(now), formatTime(now))
	return err
}

func (s *Service) DownloadExport(ctx context.Context, taskID string) ([]byte, string, error) {
	if s.tasks != nil {
		task, err := s.tasks.Get(ctx, taskID)
		if err != nil {
			return nil, "", err
		}
		if task.Type != TaskTypeExport {
			return nil, "", panelerr.NotFound("key_asset_export")
		}
		if task.Status != tasks.StatusCompleted {
			return nil, "", panelerr.NotFound("key_asset_export")
		}
	}
	var export models.KeyAssetExport
	if err := orm.New(s.exportDB()).From("key_asset_exports").Select("filename", "file_path", "expires_at").Where("task_id = ?", taskID).First(ctx, &export); err != nil {
		if err == sql.ErrNoRows {
			return nil, "", panelerr.NotFound("key_asset_export")
		}
		return nil, "", err
	}
	if !export.ExpiresAt.IsZero() && time.Now().UTC().After(export.ExpiresAt) {
		_ = orm.New(s.exportDB()).From("key_asset_exports").Where("task_id = ?", taskID).Delete(ctx)
		_ = os.Remove(export.FilePath)
		return nil, "", panelerr.NotFound("key_asset_export")
	}
	if !pathWithinDir(s.exportDir, export.FilePath) {
		// A stored export must live inside the export directory; reject any
		// record whose file path escapes it (tampered DB or stale data).
		return nil, "", panelerr.NotFound("key_asset_export")
	}
	content, err := os.ReadFile(export.FilePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, "", panelerr.NotFound("key_asset_export")
		}
		return nil, "", err
	}
	return content, export.Filename, nil
}

func (s *Service) startExportCleanup() {
	s.cleanupOnce.Do(func() {
		go func() {
			ticker := time.NewTicker(5 * time.Minute)
			defer ticker.Stop()
			for range ticker.C {
				now := time.Now().UTC()
				s.cleanupExpiredExports(context.Background(), now)
				s.cleanupExpiredImportPlans(context.Background(), now)
			}
		}()
	})
}

func (s *Service) cleanupExpiredExports(ctx context.Context, now time.Time) {
	exports := []models.KeyAssetExport{}
	if err := orm.New(s.exportDB()).From("key_asset_exports").Select("task_id", "file_path").Where("expires_at <> ''").And("expires_at <= ?", formatTime(now)).All(ctx, &exports); err != nil {
		return
	}
	expired := map[string]string{}
	for _, export := range exports {
		expired[export.TaskID] = export.FilePath
	}
	if len(expired) == 0 {
		return
	}

	for taskID, filePath := range expired {
		if err := orm.New(s.exportDB()).From("key_asset_exports").Where("task_id = ?", taskID).And("expires_at <= ?", formatTime(now)).Delete(ctx); err != nil {
			continue
		}
		_ = os.Remove(filePath)
	}
}

// cleanupExpiredImportPlans removes persisted import plan metadata files that
// have expired or are malformed. In-memory plans are lost on restart, so this
// prevents orphaned plan files from accumulating forever in tmp/key-assets.
func (s *Service) cleanupExpiredImportPlans(_ context.Context, now time.Time) {
	entries, err := os.ReadDir(s.importDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		path := filepath.Join(s.importDir, entry.Name())
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var meta importPlanFile
		if err := json.Unmarshal(raw, &meta); err != nil {
			_ = os.Remove(path)
			continue
		}
		expiresAt := parseTime(meta.ExpiresAt)
		if expiresAt.IsZero() || !now.Before(expiresAt) {
			_ = os.Remove(path)
		}
	}
}

func pathWithinDir(root, target string) bool {
	root = filepath.Clean(strings.TrimSpace(root))
	if root == "" || root == "." {
		return false
	}
	rel, err := filepath.Rel(root, filepath.Clean(target))
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return false
	}
	return true
}

func (s *Service) PreflightImport(ctx context.Context, in ImportPreflightRequest) (ImportPreflightResult, error) {
	archiveBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(in.ArchiveBase64))
	if err != nil {
		return ImportPreflightResult{}, panelerr.Validation("key_asset_archive_tampered", "Key asset archive is invalid")
	}
	payload, err := decryptArchive(archiveBytes, in.Password)
	if err != nil {
		return ImportPreflightResult{}, err
	}
	now := time.Now().UTC()
	assets := make([]storedAsset, 0, len(payload.Assets))
	conflicts := []ImportConflict{}
	overwriteInUse := []string{}
	for _, item := range payload.Assets {
		if isReservedSystemAssetID(item.ID) {
			return ImportPreflightResult{}, systemAssetMutationError()
		}
		if item.Metadata[systemManagedKey] == true {
			return ImportPreflightResult{}, systemAssetMutationError()
		}
		origin, _ := item.Metadata["origin"].(string)
		if strings.EqualFold(strings.TrimSpace(origin), "acme") {
			return ImportPreflightResult{}, panelerr.NotFound("key asset")
		}
		stored, err := s.prepareImportedAsset(ctx, ImportRequest{
			Type:           item.Type,
			Name:           item.Name,
			ParentAssetID:  item.ParentAssetID,
			CommonName:     item.CommonName,
			Algorithm:      item.Algorithm,
			KeySize:        item.KeySize,
			CertificatePEM: item.CertificatePEM,
			PrivateKeyPEM:  item.PrivateKeyPEM,
			PublicKey:      item.PublicKey,
		}, item.ID)
		if err != nil {
			return ImportPreflightResult{}, err
		}
		stored.Metadata = cloneMetadata(item.Metadata)
		stored.CreatedAt = now
		stored.UpdatedAt = now
		assets = append(assets, stored)
		if existingByID, err := s.getStoredAsset(ctx, item.ID); err == nil {
			if isSystemManagedAsset(existingByID.Asset) || isACMEAsset(existingByID.Asset) {
				return ImportPreflightResult{}, systemAssetMutationError()
			}
			conflicts = append(conflicts, ImportConflict{IncomingID: item.ID, IncomingName: item.Name, ExistingID: existingByID.ID, ExistingName: existingByID.Name, ConflictByID: true})
			if used, err := s.assetInUse(ctx, existingByID.ID); err == nil && used {
				overwriteInUse = append(overwriteInUse, existingByID.ID)
			}
		}
		existingByName, err := s.getStoredAssetByName(ctx, item.Name)
		if err == nil && existingByName.ID != item.ID {
			if isSystemManagedAsset(existingByName.Asset) || isACMEAsset(existingByName.Asset) {
				return ImportPreflightResult{}, systemAssetMutationError()
			}
			conflicts = append(conflicts, ImportConflict{IncomingID: item.ID, IncomingName: item.Name, ExistingID: existingByName.ID, ExistingName: existingByName.Name, ConflictByName: true})
		}
	}
	planID := id.New("kimport")
	if err := os.MkdirAll(s.importDir, 0o700); err != nil {
		return ImportPreflightResult{}, err
	}
	planPath := filepath.Join(s.importDir, planID+".json")
	expiresAt := now.Add(30 * time.Minute)
	planMeta, err := json.MarshalIndent(importPlanFile{
		SchemaVersion: importPlanFileSchemaVersion,
		PlanID:        planID,
		ExpiresAt:     formatTime(expiresAt),
	}, "", "  ")
	if err != nil {
		return ImportPreflightResult{}, err
	}
	if err := os.WriteFile(planPath, planMeta, 0o600); err != nil {
		return ImportPreflightResult{}, err
	}
	s.planMu.Lock()
	s.importPlans[planID] = &importPlan{ID: planID, FilePath: planPath, Assets: assets, Conflicts: conflicts, ExpiresAt: expiresAt}
	s.planMu.Unlock()
	resultAssets := make([]ImportAssetCheck, 0, len(assets))
	for _, asset := range assets {
		resultAssets = append(resultAssets, ImportAssetCheck{
			ID:            asset.ID,
			Type:          asset.Type,
			Name:          asset.Name,
			ParentAssetID: asset.ParentAssetID,
			Algorithm:     asset.Algorithm,
			KeySize:       asset.KeySize,
			CommonName:    asset.CommonName,
			Fingerprint:   asset.Fingerprint,
			StandaloneTLS: asset.Type == TypeTLSCertificate && strings.TrimSpace(asset.ParentAssetID) == "",
		})
	}
	sort.Strings(overwriteInUse)
	return ImportPreflightResult{
		PlanID:         planID,
		ExpiresAt:      expiresAt,
		Assets:         resultAssets,
		Conflicts:      dedupeConflicts(conflicts),
		OverwriteInUse: dedupeStrings(overwriteInUse),
	}, nil
}

type importTaskParams struct {
	PlanID                    string `json:"planId"`
	Strategy                  string `json:"strategy"`
	ConfirmOverwriteInUse     bool   `json:"confirmOverwriteInUse"`
	ConfirmDangerousOverwrite bool   `json:"confirmDangerousOverwrite"`
}

func (s *Service) ExecuteImport(ctx context.Context, planID string, in ImportExecuteRequest) (ImportExecuteResult, error) {
	plan, err := s.getImportPlan(planID)
	if err != nil {
		return ImportExecuteResult{}, err
	}
	strategy, err := normalizeImportStrategy(in.Strategy)
	if err != nil {
		return ImportExecuteResult{}, err
	}
	if err := s.validateImportExecute(ctx, plan, strategy, in); err != nil {
		return ImportExecuteResult{}, err
	}
	params, err := json.Marshal(importTaskParams{
		PlanID:                    plan.ID,
		Strategy:                  strategy,
		ConfirmOverwriteInUse:     in.ConfirmOverwriteInUse,
		ConfirmDangerousOverwrite: in.ConfirmDangerousOverwrite,
	})
	if err != nil {
		return ImportExecuteResult{}, err
	}
	task, err := s.queueAssetTask(ctx, TaskTypeImport, "", "Importing key assets", string(params))
	if err != nil {
		return ImportExecuteResult{}, err
	}
	return ImportExecuteResult{TaskID: task.ID}, nil
}

func normalizeImportStrategy(strategy string) (string, error) {
	strategy = strings.TrimSpace(strategy)
	if strategy == "" {
		strategy = "skip_existing"
	}
	if strategy != "skip_existing" && strategy != "generate_new_id" && strategy != "overwrite_existing" {
		return "", panelerr.Validation("key_asset_import_conflict", "Import conflict strategy is invalid")
	}
	return strategy, nil
}

func (s *Service) validateImportExecute(ctx context.Context, plan *importPlan, strategy string, in ImportExecuteRequest) error {
	if strategy == "overwrite_existing" {
		for _, conflict := range plan.Conflicts {
			if conflict.ConflictByName && conflict.ExistingID != conflict.IncomingID {
				return panelerr.Validation("key_asset_import_conflict", "Name conflicts with a different asset and cannot be overwritten automatically")
			}
		}
		for _, assetID := range dedupeStrings(planOverwriteTargets(plan.Conflicts)) {
			used, err := s.assetInUse(ctx, assetID)
			if err != nil {
				return err
			}
			if used && !in.ConfirmOverwriteInUse && !in.ConfirmDangerousOverwrite {
				return panelerr.Validation("key_asset_import_confirmation_required", "Overwrite confirmation is required for in-use key assets")
			}
		}
	}
	for _, asset := range plan.Assets {
		if isSystemManagedAsset(asset.Asset) {
			return systemAssetMutationError()
		}
	}
	return nil
}

func (s *Service) executeImportPlan(ctx context.Context, plan *importPlan, strategy string, in ImportExecuteRequest) error {
	if err := s.validateImportExecute(ctx, plan, strategy, in); err != nil {
		return err
	}
	assets := cloneStoredAssets(plan.Assets)
	skipped := 0
	idMap := map[string]string{}
	for i := range assets {
		originalID := assets[i].ID
		if strategy == "generate_new_id" {
			if _, err := s.getStoredAsset(ctx, originalID); err == nil {
				assets[i].ID = id.New(importIDPrefix(assets[i].Type))
			}
			if existingByName, err := s.getStoredAssetByName(ctx, assets[i].Name); err == nil && existingByName.ID != assets[i].ID {
				assets[i].Name = generatedImportName(assets[i].Name, assets[i].ID)
			}
		}
		idMap[originalID] = assets[i].ID
	}
	for i := range assets {
		if parentID := strings.TrimSpace(assets[i].ParentAssetID); parentID != "" {
			if mapped := idMap[parentID]; mapped != "" {
				assets[i].ParentAssetID = mapped
			}
		}
	}
	imported := []Asset{}
	commitAssetChunk := func(chunk []storedAsset) error {
		return orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
			for _, asset := range chunk {
				if strategy == "skip_existing" {
					if _, err := s.getStoredAssetTx(ctx, tx, asset.ID); err == nil {
						skipped++
						continue
					}
					if existingByName, err := s.getStoredAssetByNameTx(ctx, tx, asset.Name); err == nil && existingByName.ID != asset.ID {
						skipped++
						continue
					}
				}
				if strategy == "overwrite_existing" {
					if existing, err := s.getStoredAssetTx(ctx, tx, asset.ID); err == nil {
						if isSystemManagedAsset(existing.Asset) || isACMEAsset(existing.Asset) {
							return systemAssetMutationError()
						}
						asset.CreatedAt = existing.CreatedAt
						asset.UpdatedAt = time.Now().UTC()
						if err := s.updateAssetTx(ctx, tx, asset); err != nil {
							return err
						}
						imported = append(imported, decorateAsset(asset.Asset, nil, 0))
						continue
					}
				}
				if asset.CreatedAt.IsZero() {
					asset.CreatedAt = time.Now().UTC()
				}
				asset.UpdatedAt = asset.CreatedAt
				if err := s.insertAssetTx(ctx, tx, asset); err != nil {
					return err
				}
				imported = append(imported, decorateAsset(asset.Asset, nil, 0))
			}
			return nil
		})
	}
	const importBatchSize = 50
	var panelAssetToActivate *storedAsset
	var nonPanelAssets []storedAsset
	if strategy == "overwrite_existing" {
		_, panelAssetID, err := s.panelTLSSelection(ctx)
		if err != nil {
			return err
		}
		if panelAssetID != "" {
			for i := range assets {
				if assets[i].ID == panelAssetID {
					if _, getErr := s.getStoredAsset(ctx, assets[i].ID); getErr == nil {
						candidate := assets[i]
						panelAssetToActivate = &candidate
						continue
					}
				}
				nonPanelAssets = append(nonPanelAssets, assets[i])
			}
		} else {
			nonPanelAssets = assets
		}
	} else {
		nonPanelAssets = assets
	}
	for start := 0; start < len(nonPanelAssets); start += importBatchSize {
		if err := ctx.Err(); err != nil {
			return err
		}
		end := start + importBatchSize
		if end > len(nonPanelAssets) {
			end = len(nonPanelAssets)
		}
		if err := commitAssetChunk(nonPanelAssets[start:end]); err != nil {
			return err
		}
	}
	if panelAssetToActivate != nil {
		if err := paneltls.WithUpdate(func() error {
			panelDomain, panelAssetID, err := s.panelTLSSelection(ctx)
			if err != nil {
				return err
			}
			if panelAssetID != panelAssetToActivate.ID {
				return commitAssetChunk([]storedAsset{*panelAssetToActivate})
			}
			snapshot, err := paneltls.SnapshotFixedPair(s.cfg.DataRoot)
			if err != nil {
				return err
			}
			if err := s.activatePanelTLSAsset(ctx, panelDomain, *panelAssetToActivate); err != nil {
				return errors.Join(err, paneltls.RestoreFixedPair(s.cfg.DataRoot, snapshot))
			}
			if err := commitAssetChunk([]storedAsset{*panelAssetToActivate}); err != nil {
				return errors.Join(err, paneltls.RestoreFixedPair(s.cfg.DataRoot, snapshot))
			}
			return nil
		}); err != nil {
			return err
		}
	}
	if err := s.refreshApplications(ctx); err != nil {
		return err
	}
	s.forgetImportPlan(plan.ID)
	_ = imported
	_ = skipped
	return nil
}

func (s *Service) refreshApplications(ctx context.Context) error {
	if s.applications == nil {
		return nil
	}
	var joined error
	if _, err := s.applications.RedeployEnabledApplications(ctx); err != nil {
		joined = errors.Join(joined, err)
	}
	if err := s.applications.ReconcileReverseProxy(ctx); err != nil {
		joined = errors.Join(joined, err)
	}
	return joined
}

func (s *Service) prepareImportedAsset(ctx context.Context, in ImportRequest, forcedID string) (storedAsset, error) {
	assetType := strings.TrimSpace(in.Type)
	switch assetType {
	case TypeCACertificate, TypeTLSCertificate:
		return s.prepareImportedCertificateAsset(ctx, in, forcedID, false)
	case TypeSSHKeyPair:
		return s.prepareImportedSSHAsset(in, forcedID)
	default:
		return storedAsset{}, panelerr.Validation("key_asset_type_invalid", "Key asset type is invalid")
	}
}

func (s *Service) prepareImportedSystemCertificateAsset(ctx context.Context, in ImportRequest, forcedID string) (storedAsset, error) {
	return s.prepareImportedCertificateAsset(ctx, in, forcedID, true)
}

func (s *Service) prepareImportedCertificateAsset(ctx context.Context, in ImportRequest, forcedID string, allowSystemManagedParent bool) (storedAsset, error) {
	cert, normalizedCertPEM, err := parseCertificatePEM(in.CertificatePEM)
	if err != nil {
		return storedAsset{}, err
	}
	key, privateKeyPEM, err := parsePrivateKeyPEM(in.PrivateKeyPEM)
	if err != nil {
		return storedAsset{}, err
	}
	if err := ensurePublicKeyMatches(cert.PublicKey, key.public); err != nil {
		return storedAsset{}, err
	}
	publicKeyText, explicitPublicKey, err := parsePublicKeyText(firstNonEmpty(in.PublicKeyPEM, in.PublicKey))
	if err != nil {
		return storedAsset{}, err
	}
	if explicitPublicKey != nil {
		if err := ensurePublicKeyMatches(key.public, explicitPublicKey); err != nil {
			return storedAsset{}, err
		}
	} else {
		publicKeyPEM, err := marshalPublicKeyPEM(key.public)
		if err != nil {
			return storedAsset{}, err
		}
		publicKeyText = string(publicKeyPEM)
	}
	assetType := strings.TrimSpace(in.Type)
	if cert.IsCA {
		assetType = TypeCACertificate
	} else if assetType == "" {
		assetType = TypeTLSCertificate
	}
	if assetType == TypeCACertificate && !cert.IsCA {
		return storedAsset{}, panelerr.Validation("key_asset_ca_invalid", "Certificate is not a CA certificate")
	}
	parentID := strings.TrimSpace(in.ParentAssetID)
	if assetType == TypeTLSCertificate && parentID != "" {
		parent, err := s.getStoredAsset(ctx, parentID)
		if err != nil {
			return storedAsset{}, err
		}
		if parent.Type != TypeCACertificate {
			return storedAsset{}, panelerr.Validation("key_asset_ca_invalid", "Selected parent asset is not a CA certificate")
		}
		if isSystemManagedAsset(parent.Asset) && !allowSystemManagedParent {
			return storedAsset{}, systemAssetMutationError()
		}
		parentCert, err := parent.certificate()
		if err != nil {
			return storedAsset{}, err
		}
		if err := cert.CheckSignatureFrom(parentCert); err != nil {
			return storedAsset{}, panelerr.Validation("key_asset_ca_invalid", "TLS certificate is not signed by the selected CA")
		}
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = strings.TrimSpace(cert.Subject.CommonName)
		if name == "" {
			name = forcedID
		}
	}
	commonName := strings.TrimSpace(in.CommonName)
	if commonName == "" {
		commonName = cert.Subject.CommonName
	}
	ips := make([]string, 0, len(cert.IPAddresses))
	for _, ip := range cert.IPAddresses {
		ips = append(ips, ip.String())
	}
	return storedAsset{
		Asset: Asset{
			ID:            firstNonEmpty(forcedID, id.New(importIDPrefix(assetType))),
			Type:          assetType,
			Name:          name,
			ParentAssetID: parentID,
			Algorithm:     key.algorithm,
			KeySize:       key.keySize,
			CommonName:    commonName,
			DNSNames:      append([]string(nil), cert.DNSNames...),
			IPAddresses:   ips,
			Fingerprint:   certificateFingerprint(cert),
			PublicKey:     publicKeyText,
			Metadata:      map[string]any{"origin": "imported"},
			NotBefore:     cert.NotBefore,
			NotAfter:      cert.NotAfter,
		},
		certificateText:      string(normalizedCertPEM),
		privateKeyCiphertext: string(privateKeyPEM),
	}, nil
}

func (s *Service) prepareImportedSSHAsset(in ImportRequest, forcedID string) (storedAsset, error) {
	key, privateKeyPEM, err := parsePrivateKeyPEM(in.PrivateKeyPEM)
	if err != nil {
		return storedAsset{}, err
	}
	publicKeyText, explicitPublicKey, err := parsePublicKeyText(firstNonEmpty(in.PublicKeyPEM, in.PublicKey))
	if err != nil {
		return storedAsset{}, err
	}
	if explicitPublicKey != nil {
		if err := ensurePublicKeyMatches(key.public, explicitPublicKey); err != nil {
			return storedAsset{}, err
		}
	} else {
		material, err := buildSSHMaterial(key, privateKeyPEM, "")
		if err != nil {
			return storedAsset{}, err
		}
		publicKeyText = material.publicKeyText
	}
	sshPublic, _, _, _, err := ssh.ParseAuthorizedKey([]byte(publicKeyText))
	if err != nil {
		return storedAsset{}, panelerr.Validation("key_asset_type_invalid", "SSH public key is invalid")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = firstNonEmpty(forcedID, id.New("ssh"))
	}
	return storedAsset{
		Asset: Asset{
			ID:          firstNonEmpty(forcedID, id.New("ssh")),
			Type:        TypeSSHKeyPair,
			Name:        name,
			Algorithm:   key.algorithm,
			KeySize:     key.keySize,
			Fingerprint: sshFingerprint(sshPublic),
			PublicKey:   strings.TrimSpace(publicKeyText),
			Metadata:    map[string]any{"origin": "imported"},
		},
		privateKeyCiphertext: string(privateKeyPEM),
	}, nil
}

func parseInternalFileSource(source string) (string, string, error) {
	parts := strings.Split(strings.TrimSpace(source), ":")
	if len(parts) != 3 {
		return "", "", panelerr.Validation("panel_file_source_invalid", "Panel file source is invalid")
	}
	switch parts[0] {
	case "key_asset":
		return parts[1], parts[2], nil
	default:
		return "", "", panelerr.Validation("panel_file_source_invalid", "Panel file source is invalid")
	}
}

func (s *Service) getStoredAsset(ctx context.Context, assetID string) (storedAsset, error) {
	asset, err := scanStoredAsset(orm.RawRow(ctx, s.db, `SELECT `+assetColumns+` FROM key_assets WHERE id=?`, assetID))
	if err == sql.ErrNoRows {
		return storedAsset{}, panelerr.NotFound("key asset")
	}
	return asset, err
}

func (s *Service) getStoredAssetByName(ctx context.Context, name string) (storedAsset, error) {
	asset, err := scanStoredAsset(orm.RawRow(ctx, s.db, `SELECT `+assetColumns+` FROM key_assets WHERE name=?`, strings.TrimSpace(name)))
	if err == sql.ErrNoRows {
		return storedAsset{}, panelerr.NotFound("key asset")
	}
	return asset, err
}

func (s *Service) getStoredAssetTx(ctx context.Context, tx *sql.Tx, assetID string) (storedAsset, error) {
	asset, err := scanStoredAsset(orm.RawRow(ctx, tx, `SELECT `+assetColumns+` FROM key_assets WHERE id=?`, assetID))
	if err == sql.ErrNoRows {
		return storedAsset{}, panelerr.NotFound("key asset")
	}
	return asset, err
}

func (s *Service) getStoredAssetByNameTx(ctx context.Context, tx *sql.Tx, name string) (storedAsset, error) {
	asset, err := scanStoredAsset(orm.RawRow(ctx, tx, `SELECT `+assetColumns+` FROM key_assets WHERE name=?`, strings.TrimSpace(name)))
	if err == sql.ErrNoRows {
		return storedAsset{}, panelerr.NotFound("key asset")
	}
	return asset, err
}

func (s *Service) insertAsset(ctx context.Context, asset storedAsset) error {
	return orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		return s.insertAssetTx(ctx, tx, asset)
	})
}

func (s *Service) insertAssetTx(ctx context.Context, tx *sql.Tx, asset storedAsset) error {
	privateKeyCiphertext, err := s.secrets.Encrypt(asset.ID, asset.Type, "private_key", []byte(asset.privateKeyCiphertext))
	if err != nil {
		return err
	}
	metadataJSON, err := json.Marshal(asset.Metadata)
	if err != nil {
		return err
	}
	_, err = orm.RawExec(ctx, tx, `INSERT INTO key_assets(id,type,name,parent_asset_id,algorithm,key_size,common_name,dns_names_json,ip_addresses_json,fingerprint,certificate_ciphertext,private_key_ciphertext,public_key,metadata_json,not_before,not_after,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		asset.ID, asset.Type, asset.Name, strings.TrimSpace(asset.ParentAssetID), asset.Algorithm, asset.KeySize, asset.CommonName, mustJSON(asset.DNSNames), mustJSON(asset.IPAddresses), asset.Fingerprint, asset.certificateText, privateKeyCiphertext, asset.PublicKey, string(metadataJSON), formatOptionalTime(asset.NotBefore), formatOptionalTime(asset.NotAfter), formatTime(asset.CreatedAt), formatTime(asset.UpdatedAt))
	return err
}

func (s *Service) updateAsset(ctx context.Context, asset storedAsset) error {
	if asset.Type != TypeTLSCertificate {
		return orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
			return s.updateAssetTx(ctx, tx, asset)
		})
	}
	return paneltls.WithUpdate(func() error {
		panelDomain, panelAssetID, err := s.panelTLSSelection(ctx)
		if err != nil {
			return err
		}
		activatedPanelAsset := panelAssetID != "" && panelAssetID == asset.ID
		var snapshot paneltls.FixedPairSnapshot
		if activatedPanelAsset {
			snapshot, err = paneltls.SnapshotFixedPair(s.cfg.DataRoot)
			if err != nil {
				return err
			}
			if err := s.activatePanelTLSAsset(ctx, panelDomain, asset); err != nil {
				return errors.Join(err, paneltls.RestoreFixedPair(s.cfg.DataRoot, snapshot))
			}
		}
		if err := orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
			return s.updateAssetTx(ctx, tx, asset)
		}); err != nil {
			if activatedPanelAsset {
				return errors.Join(err, paneltls.RestoreFixedPair(s.cfg.DataRoot, snapshot))
			}
			return err
		}
		return nil
	})
}

func (s *Service) updateAssetTx(ctx context.Context, tx *sql.Tx, asset storedAsset) error {
	privateKeyCiphertext, err := s.secrets.Encrypt(asset.ID, asset.Type, "private_key", []byte(asset.privateKeyCiphertext))
	if err != nil {
		return err
	}
	metadataJSON, err := json.Marshal(asset.Metadata)
	if err != nil {
		return err
	}
	_, err = orm.RawExec(ctx, tx, `UPDATE key_assets SET type=?,name=?,parent_asset_id=?,algorithm=?,key_size=?,common_name=?,dns_names_json=?,ip_addresses_json=?,fingerprint=?,certificate_ciphertext=?,private_key_ciphertext=?,public_key=?,metadata_json=?,not_before=?,not_after=?,updated_at=? WHERE id=?`,
		asset.Type, asset.Name, strings.TrimSpace(asset.ParentAssetID), asset.Algorithm, asset.KeySize, asset.CommonName, mustJSON(asset.DNSNames), mustJSON(asset.IPAddresses), asset.Fingerprint, asset.certificateText, privateKeyCiphertext, asset.PublicKey, string(metadataJSON), formatOptionalTime(asset.NotBefore), formatOptionalTime(asset.NotAfter), formatTime(asset.UpdatedAt), asset.ID)
	return err
}

func (s *Service) decryptPrivateKeyPEM(asset storedAsset) ([]byte, error) {
	return s.secrets.Decrypt(asset.ID, asset.Type, "private_key", asset.privateKeyCiphertext)
}

func (s *Service) decryptPrivateKey(asset storedAsset) (crypto.PrivateKey, error) {
	privateKeyPEM, err := s.decryptPrivateKeyPEM(asset)
	if err != nil {
		return nil, err
	}
	key, _, err := parsePrivateKeyPEM(string(privateKeyPEM))
	if err != nil {
		return nil, err
	}
	return key.private, nil
}

func (asset storedAsset) certificate() (*x509.Certificate, error) {
	if strings.TrimSpace(asset.certificateText) == "" {
		return nil, panelerr.Validation("key_asset_type_invalid", "Certificate asset has no certificate data")
	}
	cert, _, err := parseCertificatePEM(asset.certificateText)
	return cert, err
}

func (s *Service) assetReferences(ctx context.Context) (map[string][]AssetReference, error) {
	tlsAssets, err := s.listStoredAssetsByType(ctx, TypeTLSCertificate)
	if err != nil {
		return nil, err
	}
	type appRow struct {
		id, name, specYAML string
	}
	rows, err := orm.Raw(ctx, s.db, `SELECT id,name,spec_yaml FROM applications`)
	if err != nil {
		return nil, err
	}
	var apps []appRow
	for rows.Next() {
		var item appRow
		if err := rows.Scan(&item.id, &item.name, &item.specYAML); err != nil {
			_ = rows.Close()
			return nil, err
		}
		apps = append(apps, item)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	routeRows, err := orm.Raw(ctx, s.db, `SELECT app_id, domain FROM reverse_proxy_routes WHERE app_id <> 'facility-reverse-proxy'`)
	if err != nil {
		return nil, err
	}
	routesByApp := map[string][]struct{ Domain string }{}
	for routeRows.Next() {
		var appID, domain string
		if err := routeRows.Scan(&appID, &domain); err != nil {
			_ = routeRows.Close()
			return nil, err
		}
		routesByApp[appID] = append(routesByApp[appID], struct{ Domain string }{Domain: domain})
	}
	if err := routeRows.Err(); err != nil {
		_ = routeRows.Close()
		return nil, err
	}
	if err := routeRows.Close(); err != nil {
		return nil, err
	}

	references := map[string][]AssetReference{}
	var panelTLSAssetID string
	if err := orm.New(s.db).From("runtime_settings").Where("key = ?", "panel.tlsCertificateId").Select("value").ScanValue(ctx, &panelTLSAssetID); err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	if panelTLSAssetID = strings.TrimSpace(panelTLSAssetID); panelTLSAssetID != "" {
		references[panelTLSAssetID] = appendAssetReference(references[panelTLSAssetID], AssetReference{
			ResourceType: "settings",
			ResourceID:   "runtime",
			ResourceName: "Panel HTTPS",
			Relation:     "panel_tls",
		})
	}
	for _, app := range apps {
		for _, assetID := range extractAssetIDsFromSpec(app.specYAML, "key_asset:") {
			references[assetID] = appendAssetReference(references[assetID], AssetReference{
				ResourceType: "application",
				ResourceID:   app.id,
				ResourceName: app.name,
				Relation:     "panel_file",
			})
		}
		rules := routesByApp[app.id]
		if len(rules) == 0 {
			continue
		}
		for _, asset := range tlsAssets {
			for _, rule := range rules {
				domains := append(append([]string(nil), asset.DNSNames...), asset.IPAddresses...)
				for _, domain := range domains {
					if certificateDomainMatches(domain, rule.Domain) {
						references[asset.ID] = appendAssetReference(references[asset.ID], AssetReference{
							ResourceType: "application",
							ResourceID:   app.id,
							ResourceName: app.name,
							Relation:     "reverse_proxy",
						})
					}
				}
			}
		}
	}
	return references, nil
}

func (s *Service) assetInUse(ctx context.Context, assetID string) (bool, error) {
	references, err := s.assetReferences(ctx)
	if err != nil {
		return false, err
	}
	return len(references[assetID]) > 0, nil
}

func (s *Service) listStoredAssetsByType(ctx context.Context, assetType string) ([]storedAsset, error) {
	rows, err := orm.Raw(ctx, s.db, `SELECT `+assetColumns+` FROM key_assets WHERE type=? ORDER BY name`, assetType)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	assets := []storedAsset{}
	for rows.Next() {
		asset, err := scanStoredAsset(rows)
		if err != nil {
			return nil, err
		}
		assets = append(assets, asset)
	}
	return assets, rows.Err()
}

func appendAssetReference(references []AssetReference, candidate AssetReference) []AssetReference {
	for _, reference := range references {
		if reference.ResourceType == candidate.ResourceType &&
			reference.ResourceID == candidate.ResourceID &&
			reference.Relation == candidate.Relation {
			return references
		}
	}
	return append(references, candidate)
}

func (s *Service) childCounts(ctx context.Context) (map[string]int, error) {
	rows, err := orm.Raw(ctx, s.db, `SELECT parent_asset_id,COUNT(*) FROM key_assets WHERE parent_asset_id<>'' GROUP BY parent_asset_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int{}
	for rows.Next() {
		var parentID string
		var count int
		if err := rows.Scan(&parentID, &count); err != nil {
			return nil, err
		}
		counts[parentID] = count
	}
	return counts, rows.Err()
}

func scanStoredAsset(row interface{ Scan(dest ...any) error }) (storedAsset, error) {
	var asset storedAsset
	var dnsNamesJSON, ipAddressesJSON, metadataJSON string
	var notBefore, notAfter, createdAt, updatedAt string
	err := row.Scan(&asset.ID, &asset.Type, &asset.Name, &asset.ParentAssetID, &asset.Algorithm, &asset.KeySize, &asset.CommonName, &dnsNamesJSON, &ipAddressesJSON, &asset.Fingerprint, &asset.certificateText, &asset.privateKeyCiphertext, &asset.PublicKey, &metadataJSON, &notBefore, &notAfter, &createdAt, &updatedAt)
	if err != nil {
		return storedAsset{}, err
	}
	_ = json.Unmarshal([]byte(dnsNamesJSON), &asset.DNSNames)
	_ = json.Unmarshal([]byte(ipAddressesJSON), &asset.IPAddresses)
	if metadataJSON != "" {
		_ = json.Unmarshal([]byte(metadataJSON), &asset.Metadata)
	}
	if asset.Metadata == nil {
		asset.Metadata = map[string]any{}
	}
	asset.NotBefore = parseTime(notBefore)
	asset.NotAfter = parseTime(notAfter)
	asset.CreatedAt = parseTime(createdAt)
	asset.UpdatedAt = parseTime(updatedAt)
	return asset, nil
}

const assetColumns = `id,type,name,parent_asset_id,algorithm,key_size,common_name,dns_names_json,ip_addresses_json,fingerprint,certificate_ciphertext,private_key_ciphertext,public_key,metadata_json,COALESCE(not_before,''),COALESCE(not_after,''),created_at,updated_at`

func decorateAsset(asset Asset, references []AssetReference, childCount int) Asset {
	asset.References = append([]AssetReference(nil), references...)
	asset.InUse = len(references) > 0
	asset.ChildCount = childCount
	asset.HasChildren = childCount > 0
	asset.CanReissue = asset.Type == TypeTLSCertificate && strings.TrimSpace(asset.ParentAssetID) != ""
	asset.CanRegenerate = asset.Type == TypeSSHKeyPair
	asset.FileKinds = fileKindsForAsset(asset.Type)
	return asset
}

func isSystemManagedAsset(asset Asset) bool {
	return asset.Metadata[systemManagedKey] == true
}

func isACMEAsset(asset Asset) bool {
	origin, _ := asset.Metadata["origin"].(string)
	return strings.EqualFold(strings.TrimSpace(origin), "acme")
}

func isReservedSystemAssetID(assetID string) bool {
	switch strings.TrimSpace(assetID) {
	case SystemAgentCAAssetID, SystemAgentClientAssetID, SystemPanelCAAssetID, SystemPanelTLSAssetID:
		return true
	default:
		return strings.HasPrefix(strings.TrimSpace(assetID), "agent-server-")
	}
}

func systemAssetMutationError() error {
	return panelerr.Conflict("key_asset_system_managed", "System-managed key assets can only be reset from the system certificates page")
}

// userVisibleAssetsFilter restricts user-facing summaries to non-system assets.
// Panel built-in agent TLS assets are system managed and shown on the dedicated
// system certificates page instead of the self-signed certificates / keys lists.
const userVisibleAssetsFilter = `json_extract(metadata_json,'$.systemManaged') IS NOT 1 AND COALESCE(json_extract(metadata_json,'$.systemScope'),'') <> 'agent_tls' AND COALESCE(json_extract(metadata_json,'$.origin'),'') <> 'acme'`

func panelFileMode(kind string) string {
	switch strings.TrimSpace(kind) {
	case "private_key", "ca_private_key":
		return "0600"
	default:
		return "0644"
	}
}

func importIDPrefix(assetType string) string {
	switch assetType {
	case TypeCACertificate:
		return "ca"
	case TypeTLSCertificate:
		return "cert"
	default:
		return "ssh"
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func mustJSON(value any) string {
	raw, _ := json.Marshal(value)
	return string(raw)
}

func parseTime(value string) time.Time {
	if strings.TrimSpace(value) == "" {
		return time.Time{}
	}
	parsed, _ := time.Parse(time.RFC3339Nano, value)
	return parsed
}

func formatTime(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func formatOptionalTime(value time.Time) any {
	if value.IsZero() {
		return nil
	}
	return formatTime(value)
}

func cloneMetadata(value map[string]any) map[string]any {
	if value == nil {
		return map[string]any{}
	}
	raw, _ := json.Marshal(value)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return out
}

func cloneStoredAssets(values []storedAsset) []storedAsset {
	out := make([]storedAsset, 0, len(values))
	for _, value := range values {
		next := value
		next.DNSNames = append([]string(nil), value.DNSNames...)
		next.IPAddresses = append([]string(nil), value.IPAddresses...)
		next.Metadata = cloneMetadata(value.Metadata)
		out = append(out, next)
	}
	return out
}

func dedupeStrings(values []string) []string {
	seen := map[string]struct{}{}
	out := []string{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

func dedupeConflicts(values []ImportConflict) []ImportConflict {
	type key struct {
		IncomingID string
		ExistingID string
		ByID       bool
		ByName     bool
	}
	seen := map[key]struct{}{}
	out := make([]ImportConflict, 0, len(values))
	for _, value := range values {
		k := key{IncomingID: value.IncomingID, ExistingID: value.ExistingID, ByID: value.ConflictByID, ByName: value.ConflictByName}
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		out = append(out, value)
	}
	return out
}

func generatedImportName(name, assetID string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return assetID
	}
	suffix := assetID
	if len(suffix) > 8 {
		suffix = suffix[:8]
	}
	return name + "-" + suffix
}

func planOverwriteTargets(conflicts []ImportConflict) []string {
	out := []string{}
	for _, conflict := range conflicts {
		if conflict.ExistingID != "" {
			out = append(out, conflict.ExistingID)
		}
	}
	return out
}

func (s *Service) getImportPlan(planID string) (*importPlan, error) {
	s.planMu.Lock()
	defer s.planMu.Unlock()
	plan := s.importPlans[planID]
	if plan == nil || time.Now().UTC().After(plan.ExpiresAt) {
		if plan != nil {
			_ = os.Remove(plan.FilePath)
			delete(s.importPlans, planID)
		}
		return nil, panelerr.Validation("key_asset_import_plan_expired", "Key asset import plan has expired")
	}
	return plan, nil
}

func (s *Service) forgetImportPlan(planID string) {
	s.planMu.Lock()
	plan := s.importPlans[planID]
	delete(s.importPlans, planID)
	s.planMu.Unlock()
	if plan != nil {
		_ = os.Remove(plan.FilePath)
	}
}

func extractAssetIDsFromSpec(specYAML, prefix string) []string {
	out := []string{}
	for _, line := range strings.Split(specYAML, "\n") {
		line = strings.TrimSpace(line)
		if !strings.Contains(line, prefix) {
			continue
		}
		idx := strings.Index(line, prefix)
		if idx < 0 {
			continue
		}
		value := line[idx:]
		value = strings.TrimPrefix(value, prefix)
		parts := strings.Split(value, ":")
		if len(parts) < 2 {
			continue
		}
		out = append(out, strings.Trim(parts[0], `"'`))
	}
	return out
}

func certificateDomainMatches(pattern, domain string) bool {
	pattern = strings.ToLower(strings.TrimSpace(pattern))
	domain = strings.ToLower(strings.TrimSpace(domain))
	if pattern == "" || domain == "" {
		return false
	}
	if pattern == domain {
		return true
	}
	if strings.HasPrefix(pattern, "*.") {
		suffix := strings.TrimPrefix(pattern, "*")
		if strings.HasSuffix(domain, suffix) && domain != strings.TrimPrefix(suffix, ".") {
			return true
		}
	}
	return false
}
