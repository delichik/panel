package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	appruntime "panel/internal/modules/applications/runtime"
	"panel/internal/platform/logging"

	"go.uber.org/zap"
)

const (
	imageUserProbeTimeout        = 15 * time.Second
	imageUserProbeCleanupTimeout = 30 * time.Second
	imageUserFileMaxBytes        = 64 << 10
	imageUserProbeLabel          = "user"
)

// mountOwnershipError distinguishes a host ownership failure from an image
// pull failure inside the combined ensure_image step.
type mountOwnershipError struct{ err error }

func (e *mountOwnershipError) Error() string { return e.err.Error() }

func (e *mountOwnershipError) Unwrap() error { return e.err }

type resolvedImageUser struct {
	uid int
	gid int
}

// applyPersistentMountOwnership aligns persistent mount directories that do
// not specify uid/gid with the image's default runtime user. Without this a
// directory created by the Agent as root:root (0700) is not writable by a
// non-root container process. Only the mount root is changed, never recursively,
// and explicit uid/gid always wins.
func (r *LocalRuntime) applyPersistentMountOwnership(ctx context.Context, spec appruntime.Spec) error {
	return r.applyPersistentMountOwnershipForImage(ctx, spec, spec.Image)
}

func (r *LocalRuntime) applyPersistentMountOwnershipForImage(ctx context.Context, spec appruntime.Spec, imageRef string) error {
	if r == nil || r.client == nil {
		return errors.New("runtime is not configured")
	}
	mounts := make([]appruntime.Mount, 0, len(spec.Mounts))
	for _, mount := range spec.Mounts {
		if strings.TrimSpace(mount.Type) != "persistent" || mount.ReadOnly || mount.UID != nil || mount.GID != nil {
			continue
		}
		mounts = append(mounts, mount)
	}
	if len(mounts) == 0 {
		return nil
	}
	uid, gid, ok := r.imageRuntimeUserIDs(ctx, imageRef, imageUserProbeContainerName(spec.ContainerName))
	if !ok {
		return nil
	}
	for _, mount := range mounts {
		source, err := safePersistentMountDir(r.root, spec.ApplicationID, mount.Source)
		if err != nil {
			return err
		}
		info, err := os.Stat(source)
		if err != nil {
			return fmt.Errorf("inspect persistent mount %s: %w", mount.Target, err)
		}
		if !info.IsDir() {
			return fmt.Errorf("persistent mount %s source is not a directory", mount.Target)
		}
		if err := r.chownPersistentMount(source, uid, gid); err != nil {
			return fmt.Errorf("set persistent mount %s ownership to %s: %w", mount.Target, formatImageUser(uid, gid), err)
		}
		logging.From(ctx).Info("persistent mount ownership aligned with image user",
			zap.String("mount_target", mount.Target),
			zap.String("host_path", source),
			zap.Int("uid", uid),
			zap.Int("gid", gid))
	}
	return nil
}

func (r *LocalRuntime) chownPersistentMount(path string, uid, gid int) error {
	if r.chownPath != nil {
		return r.chownPath(path, uid, gid)
	}
	return os.Chown(path, uid, gid)
}

// imageRuntimeUserIDs resolves the image's Config.User to numeric ids. An
// empty/root user means no alignment is needed. Numeric users are used as-is;
// named users are resolved from the image's /etc/passwd (and /etc/group when a
// group name is configured).
func (r *LocalRuntime) imageRuntimeUserIDs(ctx context.Context, imageRef, probeName string) (int, int, bool) {
	image, err := r.client.inspectImage(ctx, imageRef)
	if err != nil {
		logging.From(ctx).Debug("skip persistent mount ownership: image inspect failed",
			zap.String("image", imageRef), zap.Error(err))
		return 0, 0, false
	}
	user := strings.TrimSpace(image.Config.User)
	if user == "" {
		return 0, 0, false
	}
	cacheKey := firstNonEmpty(image.ID, imageRef) + "\x00" + user
	if cached, ok := r.imageUsers.Load(cacheKey); ok {
		resolved, ok := cached.(resolvedImageUser)
		if !ok {
			return 0, 0, false
		}
		return resolved.uid, resolved.gid, true
	}
	uid, gid, ok := r.resolveImageUserIDs(ctx, imageRef, user, probeName)
	if !ok || uid == 0 {
		return 0, 0, false
	}
	r.imageUsers.Store(cacheKey, resolvedImageUser{uid: uid, gid: gid})
	return uid, gid, true
}

func (r *LocalRuntime) resolveImageUserIDs(ctx context.Context, imageRef, userSpec, probeName string) (int, int, bool) {
	userPart, groupPart, hasGroup := strings.Cut(strings.TrimSpace(userSpec), ":")
	userPart = strings.TrimSpace(userPart)
	groupPart = strings.TrimSpace(groupPart)
	if userPart == "" || userPart == "root" {
		return 0, 0, false
	}

	uid, userNumeric := numericID(userPart)
	gid := -1
	explicitGID := false
	if hasGroup && groupPart != "" {
		if parsed, ok := numericID(groupPart); ok {
			gid = parsed
			explicitGID = true
		}
	}
	needPasswd := !userNumeric
	needGroup := hasGroup && groupPart != "" && !explicitGID
	if userNumeric && !needGroup {
		return uid, gid, true
	}
	err := r.client.withImageFileReader(ctx, imageRef, probeName, func(read func(string) ([]byte, error)) error {
		if needPasswd {
			passwd, err := read("/etc/passwd")
			if err != nil {
				return err
			}
			foundUID, foundGID, ok := lookupPasswd(passwd, userPart)
			if !ok {
				return fmt.Errorf("user %q is not present in image /etc/passwd", userPart)
			}
			uid = foundUID
			if !explicitGID {
				gid = foundGID
			}
		}
		if needGroup {
			group, err := read("/etc/group")
			if err == nil {
				if parsed, ok := lookupGroup(group, groupPart); ok {
					gid = parsed
				}
			}
		}
		return nil
	})
	if err != nil {
		if userNumeric {
			return uid, -1, true
		}
		logging.From(ctx).Debug("skip persistent mount ownership: image user not found",
			zap.String("image", imageRef), zap.String("user", userSpec), zap.Error(err))
		return 0, 0, false
	}
	return uid, gid, true
}

func numericID(value string) (int, bool) {
	parsed, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || parsed < 0 {
		return 0, false
	}
	return parsed, true
}

func lookupPasswd(content []byte, name string) (int, int, bool) {
	for _, line := range strings.Split(string(content), "\n") {
		fields := strings.Split(line, ":")
		if len(fields) < 4 || fields[0] != name {
			continue
		}
		uid, okUID := numericID(fields[2])
		gid, okGID := numericID(fields[3])
		if okUID && okGID {
			return uid, gid, true
		}
	}
	return 0, 0, false
}

func lookupGroup(content []byte, name string) (int, bool) {
	for _, line := range strings.Split(string(content), "\n") {
		fields := strings.Split(line, ":")
		if len(fields) < 3 || fields[0] != name {
			continue
		}
		if gid, ok := numericID(fields[2]); ok {
			return gid, true
		}
	}
	return 0, false
}

func formatImageUser(uid, gid int) string {
	if gid < 0 {
		return strconv.Itoa(uid)
	}
	return strconv.Itoa(uid) + ":" + strconv.Itoa(gid)
}

// withImageFileReader creates one disposable, never-started container so image
// files such as /etc/passwd can be read through the Docker archive API without
// depending on a shell or /bin tools inside the image.
func (c *dockerAPIClient) withImageFileReader(ctx context.Context, imageRef, probeName string, fn func(read func(string) ([]byte, error)) error) error {
	probeCtx, cancel := context.WithTimeout(ctx, imageUserProbeTimeout)
	defer cancel()
	id, err := c.createImageUserProbeContainer(probeCtx, imageRef, probeName)
	if err != nil {
		return err
	}
	defer func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.WithoutCancel(ctx), imageUserProbeCleanupTimeout)
		defer cleanupCancel()
		_ = c.removeContainer(cleanupCtx, id, true)
	}()
	return fn(func(path string) ([]byte, error) {
		return c.readContainerFile(probeCtx, id, path)
	})
}

func imageUserProbeContainerName(base string) string {
	return sanitizeContainerPart(firstNonEmpty(strings.TrimSpace(base), "panel-runtime") + "-userprobe")
}

func (c *dockerAPIClient) createImageUserProbeContainer(ctx context.Context, imageRef, probeName string) (string, error) {
	name := firstNonEmpty(strings.TrimSpace(probeName), imageUserProbeContainerName(""))
	for attempt := 0; attempt < 2; attempt++ {
		id, err := c.createMinimalContainer(ctx, imageRef, name)
		if err == nil {
			return id, nil
		}
		if !isDockerNameConflict(err) || attempt > 0 {
			return "", err
		}
		occupant, inspectErr := c.inspectContainer(ctx, name)
		if inspectErr != nil {
			return "", err
		}
		if strings.TrimSpace(occupant.Config.Labels[labelImageProbe]) != imageUserProbeLabel {
			return "", err
		}
		if removeErr := c.removeContainer(ctx, firstNonEmpty(occupant.ID, name), true); removeErr != nil && !isDockerNotFound(removeErr) {
			return "", removeErr
		}
	}
	return "", errors.New("create image user probe container failed")
}

func (c *dockerAPIClient) createMinimalContainer(ctx context.Context, imageRef, name string) (string, error) {
	payload := dockerCreateRequest{
		Image:  imageRef,
		Cmd:    []string{"true"},
		Labels: map[string]string{labelImageProbe: imageUserProbeLabel},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	query := url.Values{}
	query.Set("name", name)
	req, err := c.newRequest(ctx, http.MethodPost, "/containers/create?"+query.Encode(), bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", dockerError(res, "create image user probe container")
	}
	var out struct {
		ID string `json:"Id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return "", err
	}
	if strings.TrimSpace(out.ID) == "" {
		return "", errors.New("docker create image user probe container returned an empty id")
	}
	return out.ID, nil
}

func (c *dockerAPIClient) readContainerFile(ctx context.Context, id, path string) ([]byte, error) {
	query := url.Values{}
	query.Set("path", path)
	req, err := c.newRequest(ctx, http.MethodGet, "/containers/"+url.PathEscape(id)+"/archive?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil, os.ErrNotExist
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, dockerError(res, "read image user file")
	}
	return readFirstTarFile(res.Body)
}

func readFirstTarFile(src io.Reader) ([]byte, error) {
	reader := tar.NewReader(src)
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			return nil, errors.New("image user file archive is empty")
		}
		if err != nil {
			return nil, err
		}
		if header.Typeflag != tar.TypeReg && header.Typeflag != tar.TypeRegA {
			continue
		}
		if header.Size < 0 || header.Size > imageUserFileMaxBytes {
			return nil, errors.New("image user file is too large")
		}
		content, err := io.ReadAll(io.LimitReader(reader, imageUserFileMaxBytes+1))
		if err != nil {
			return nil, err
		}
		if len(content) > imageUserFileMaxBytes {
			return nil, errors.New("image user file is too large")
		}
		return content, nil
	}
}
