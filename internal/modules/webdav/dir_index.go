package webdav

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"sort"
	"strings"
)

// AppearanceConfig mirrors Panel's persisted appearance settings so the
// standalone WebDAV HTML directory index matches the Panel's WinUI 3 look.
type AppearanceConfig struct {
	ThemeMode    string
	Mica         bool
	Accent       string
	Background   string
	PresetID     string
	ThumbDataURL string
}

// PageStyleProvider supplies Panel's live appearance settings and preferred UI
// language to the WebDAV browser directory index.
type PageStyleProvider interface {
	WebDAVAppearance(ctx context.Context) AppearanceConfig
	WebDAVLanguage(ctx context.Context) string
}

var (
	validThemeModes = map[string]struct{}{
		"system": {},
		"light":  {},
		"dark":   {},
	}
	validAccents = map[string]struct{}{
		"blue":   {},
		"teal":   {},
		"green":  {},
		"gold":   {},
		"orange": {},
		"red":    {},
		"pink":   {},
		"purple": {},
		"gray":   {},
	}
	validBackgrounds = map[string]struct{}{
		"none":   {},
		"preset": {},
		"image":  {},
	}
	validPresets = map[string]struct{}{
		"aurora": {},
		"dusk":   {},
		"mist":   {},
		"slate":  {},
	}
	validThumbDataURLPattern = regexp.MustCompile(`^data:image/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$`)
)

func defaultAppearanceConfig() AppearanceConfig {
	return AppearanceConfig{
		ThemeMode:  "system",
		Mica:       true,
		Accent:     "blue",
		Background: "preset",
		PresetID:   "mist",
	}
}

func normalizeAppearanceConfig(cfg AppearanceConfig) AppearanceConfig {
	out := cfg
	if _, ok := validThemeModes[out.ThemeMode]; !ok {
		out.ThemeMode = "system"
	}
	if _, ok := validAccents[out.Accent]; !ok {
		out.Accent = "blue"
	}
	if _, ok := validBackgrounds[out.Background]; !ok {
		out.Background = "none"
	}
	switch out.Background {
	case "preset":
		if _, ok := validPresets[out.PresetID]; !ok {
			out.PresetID = "mist"
		}
		out.ThumbDataURL = ""
	case "image":
		out.PresetID = ""
		if !validThumbDataURLPattern.MatchString(out.ThumbDataURL) {
			out.Background = "none"
			out.ThumbDataURL = ""
		}
	default:
		out.PresetID = ""
		out.ThumbDataURL = ""
	}
	return out
}

func resolvePageLang(provider PageStyleProvider, r *http.Request) string {
	if provider != nil {
		if lang := strings.TrimSpace(provider.WebDAVLanguage(r.Context())); lang != "" {
			if strings.HasPrefix(strings.ToLower(lang), "zh") {
				return "zh-CN"
			}
			return "en"
		}
	}
	accept := strings.ToLower(strings.TrimSpace(r.Header.Get("Accept-Language")))
	if accept != "" {
		first := accept
		if idx := strings.IndexAny(first, ",;"); idx >= 0 {
			first = first[:idx]
		}
		if strings.HasPrefix(strings.TrimSpace(first), "zh") {
			return "zh-CN"
		}
	}
	return "en"
}

type dirIndexCopy struct {
	Lang            string
	PageTitle       string
	BrandSubtitle   string
	ReadOnlyBadge   string
	BackToPanel     string
	BreadcrumbLabel string
	RootTitle       string
	ParentDirLabel  string
	ColName         string
	ColSize         string
	ColModified     string
	EmptyRoot       string
	EmptyDir        string
	DownloadHint    string
	Summary         string
}

func buildDirIndexCopy(lang, heading string, isRoot bool, dirCount, fileCount int) dirIndexCopy {
	total := dirCount + fileCount
	if lang == "zh-CN" {
		summary := fmt.Sprintf("共 %d 项", total)
		if dirCount > 0 && fileCount > 0 {
			summary = fmt.Sprintf("%d 个目录，%d 个文件", dirCount, fileCount)
		} else if dirCount > 0 {
			summary = fmt.Sprintf("%d 个目录", dirCount)
		} else if fileCount > 0 {
			summary = fmt.Sprintf("%d 个文件", fileCount)
		}
		title := heading
		if isRoot {
			title = "WebDAV 文件浏览"
		}
		return dirIndexCopy{
			Lang:            "zh-CN",
			PageTitle:       title + " — Seamark WebDAV",
			BrandSubtitle:   "WebDAV",
			ReadOnlyBadge:   "只读",
			BackToPanel:     "返回面板",
			BreadcrumbLabel: "目录路径",
			RootTitle:       title,
			ParentDirLabel:  "上级目录",
			ColName:         "名称",
			ColSize:         "大小",
			ColModified:     "修改时间",
			EmptyRoot:       "当前没有启用的挂载目录。",
			EmptyDir:        "当前目录为空。",
			DownloadHint:    "下载",
			Summary:         summary,
		}
	}
	summary := fmt.Sprintf("%d items", total)
	if total == 1 {
		summary = "1 item"
	} else if dirCount > 0 && fileCount > 0 {
		summary = fmt.Sprintf("%s, %s", pluralize(dirCount, "folder", "folders"), pluralize(fileCount, "file", "files"))
	} else if dirCount > 0 {
		summary = pluralize(dirCount, "folder", "folders")
	} else if fileCount > 0 {
		summary = pluralize(fileCount, "file", "files")
	}
	title := heading
	if isRoot {
		title = "WebDAV Browser"
	}
	return dirIndexCopy{
		Lang:            "en",
		PageTitle:       title + " — Seamark WebDAV",
		BrandSubtitle:   "WebDAV",
		ReadOnlyBadge:   "Read-only",
		BackToPanel:     "Back to Panel",
		BreadcrumbLabel: "Breadcrumb",
		RootTitle:       title,
		ParentDirLabel:  "Parent directory",
		ColName:         "Name",
		ColSize:         "Size",
		ColModified:     "Modified",
		EmptyRoot:       "No mounted directories are currently enabled.",
		EmptyDir:        "This directory is empty.",
		DownloadHint:    "Download",
		Summary:         summary,
	}
}

func pluralize(n int, singular, plural string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", singular)
	}
	return fmt.Sprintf("%d %s", n, plural)
}

func isArchiveFilename(name string) bool {
	lower := strings.ToLower(name)
	for _, ext := range []string{".panel-backup", ".app-backup", ".zip", ".tar", ".gz", ".tgz", ".xz", ".zst", ".7z", ".rar"} {
		if strings.HasSuffix(lower, ext) {
			return true
		}
	}
	return false
}

func generateScriptNonce() string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "seamark-webdav"
	}
	return base64.RawStdEncoding.EncodeToString(raw[:])
}

type htmlCrumb struct {
	Label   string
	Href    string
	Current bool
}

type htmlEntry struct {
	Name       string
	Href       string
	IsDir      bool
	IsArchive  bool
	Size       string
	ModTime    string
	ModTimeISO string
}

type htmlDirPage struct {
	Copy        dirIndexCopy
	ThemeAttr   string
	MicaAttr    string
	AccentAttr  string
	BgAttr      string
	PresetAttr  string
	ThumbVarCSS template.CSS
	ScriptNonce string
	DisplayPath string
	ParentHref  string
	Crumbs      []htmlCrumb
	Entries     []htmlEntry
}

var dirIndexTemplate = template.Must(template.New("webdav-dir").Parse(`<!doctype html>
<html lang="{{.Copy.Lang}}" data-theme="{{.ThemeAttr}}" data-mica="{{.MicaAttr}}" data-accent="{{.AccentAttr}}" data-background="{{.BgAttr}}"{{if .PresetAttr}} data-preset="{{.PresetAttr}}"{{end}}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Copy.PageTitle}}</title>
<style>
:root {
  color-scheme: light;
  --font-sans: "Segoe UI Variable Text", "Segoe UI Variable Display", "Segoe UI", system-ui, "PingFang SC", "Microsoft YaHei", Arial, sans-serif;
  --font-mono: "Cascadia Mono", "SF Mono", Consolas, "Courier New", monospace;
  --panel-radius-control: 4px;
  --panel-radius-overlay: 8px;
  --panel-radius-pill: 999px;
  --panel-shell-header: 52px;
  --panel-control-height: 32px;
  --panel-bg: #f3f3f3;
  --panel-layer: rgba(255, 255, 255, 0.5);
  --panel-card: rgba(255, 255, 255, 0.7);
  --panel-card-solid: #ffffff;
  --panel-control-fill: rgba(255, 255, 255, 0.7);
  --panel-muted: rgba(0, 0, 0, 0.037);
  --panel-hover: rgba(0, 0, 0, 0.037);
  --panel-pressed: rgba(0, 0, 0, 0.06);
  --panel-text: rgba(0, 0, 0, 0.895);
  --panel-text-secondary: rgba(0, 0, 0, 0.606);
  --panel-text-muted: rgba(0, 0, 0, 0.56);
  --panel-stroke: rgba(0, 0, 0, 0.058);
  --panel-card-stroke: rgba(0, 0, 0, 0.058);
  --panel-divider: rgba(0, 0, 0, 0.08);
  --panel-input-border: rgba(0, 0, 0, 0.12);
  --panel-border-strong: rgba(0, 0, 0, 0.16);
  --panel-neutral: #5d5d5d;
  --panel-neutral-bg: rgba(0, 0, 0, 0.05);
  --panel-neutral-border: rgba(0, 0, 0, 0.12);
  --panel-mica-tint: rgba(243, 243, 243, 0.72);
  --panel-mica-blur: 24px;
  --accent-seed: #0078d4;
  --accent-fill-default: var(--accent-seed);
  --accent-fill-secondary: color-mix(in srgb, var(--accent-seed) 88%, black);
  --accent-text: color-mix(in srgb, var(--accent-seed) 72%, black);
  --accent-selected-bg: color-mix(in srgb, var(--accent-seed) 12%, transparent);
  --panel-ring: var(--panel-text);
  --motion-fast: 167ms;
  --motion-fade: 83ms;
  --ease-move: cubic-bezier(0.55, 0.55, 0, 1);{{if .ThumbVarCSS}}
  {{.ThumbVarCSS}}{{end}}
}
:root[data-accent='blue'] { --accent-seed: #0078d4; }
:root[data-accent='teal'] { --accent-seed: #038387; }
:root[data-accent='green'] { --accent-seed: #107c10; }
:root[data-accent='gold'] { --accent-seed: #986f0b; }
:root[data-accent='orange'] { --accent-seed: #ca5010; }
:root[data-accent='red'] { --accent-seed: #c50f1f; }
:root[data-accent='pink'] { --accent-seed: #c239b3; }
:root[data-accent='purple'] { --accent-seed: #8764b8; }
:root[data-accent='gray'] { --accent-seed: #69797e; }

:root[data-theme='dark'] {
  color-scheme: dark;
  --panel-bg: #202020;
  --panel-layer: rgba(58, 58, 58, 0.3);
  --panel-card: rgba(255, 255, 255, 0.05);
  --panel-card-solid: #2b2b2b;
  --panel-control-fill: rgba(255, 255, 255, 0.06);
  --panel-muted: rgba(255, 255, 255, 0.06);
  --panel-hover: rgba(255, 255, 255, 0.06);
  --panel-pressed: rgba(255, 255, 255, 0.09);
  --panel-text: #ffffff;
  --panel-text-secondary: rgba(255, 255, 255, 0.786);
  --panel-text-muted: rgba(255, 255, 255, 0.544);
  --panel-stroke: rgba(255, 255, 255, 0.07);
  --panel-card-stroke: rgba(255, 255, 255, 0.07);
  --panel-divider: rgba(255, 255, 255, 0.08);
  --panel-input-border: rgba(255, 255, 255, 0.1);
  --panel-border-strong: rgba(255, 255, 255, 0.12);
  --panel-neutral: rgba(255, 255, 255, 0.7);
  --panel-neutral-bg: rgba(255, 255, 255, 0.08);
  --panel-neutral-border: rgba(255, 255, 255, 0.2);
  --panel-mica-tint: rgba(32, 32, 32, 0.78);
  --accent-fill-default: color-mix(in srgb, var(--accent-seed) 45%, white);
  --accent-fill-secondary: color-mix(in srgb, var(--accent-seed) 55%, white);
  --accent-text: color-mix(in srgb, var(--accent-seed) 45%, white);
  --accent-selected-bg: color-mix(in srgb, var(--accent-seed) 20%, transparent);
}
@media (prefers-color-scheme: dark) {
  :root[data-theme='system'] {
    color-scheme: dark;
    --panel-bg: #202020;
    --panel-layer: rgba(58, 58, 58, 0.3);
    --panel-card: rgba(255, 255, 255, 0.05);
    --panel-card-solid: #2b2b2b;
    --panel-control-fill: rgba(255, 255, 255, 0.06);
    --panel-muted: rgba(255, 255, 255, 0.06);
    --panel-hover: rgba(255, 255, 255, 0.06);
    --panel-pressed: rgba(255, 255, 255, 0.09);
    --panel-text: #ffffff;
    --panel-text-secondary: rgba(255, 255, 255, 0.786);
    --panel-text-muted: rgba(255, 255, 255, 0.544);
    --panel-stroke: rgba(255, 255, 255, 0.07);
    --panel-card-stroke: rgba(255, 255, 255, 0.07);
    --panel-divider: rgba(255, 255, 255, 0.08);
    --panel-input-border: rgba(255, 255, 255, 0.1);
    --panel-border-strong: rgba(255, 255, 255, 0.12);
    --panel-neutral: rgba(255, 255, 255, 0.7);
    --panel-neutral-bg: rgba(255, 255, 255, 0.08);
    --panel-neutral-border: rgba(255, 255, 255, 0.2);
    --panel-mica-tint: rgba(32, 32, 32, 0.78);
    --accent-fill-default: color-mix(in srgb, var(--accent-seed) 45%, white);
    --accent-fill-secondary: color-mix(in srgb, var(--accent-seed) 55%, white);
    --accent-text: color-mix(in srgb, var(--accent-seed) 45%, white);
    --accent-selected-bg: color-mix(in srgb, var(--accent-seed) 20%, transparent);
  }
}

body::before {
  content: "";
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-color: var(--panel-mica-tint);
  background-image: linear-gradient(var(--panel-mica-tint), var(--panel-mica-tint)), var(--panel-mica-image, none);
  background-size: cover, cover;
  background-position: center, center;
}
:root[data-background='none'] body::before,
:root[data-mica='off'] body::before {
  display: none;
}
:root[data-background='image'] {
  --panel-mica-image: var(--panel-mica-thumb, none);
}
:root[data-background='image'] body::before {
  filter: blur(var(--panel-mica-blur)) saturate(1.15);
  transform: scale(1.05);
}
:root[data-background='preset'][data-preset='aurora'] {
  --panel-mica-image: radial-gradient(at 18% 22%, #2d5c8a 0%, transparent 60%), radial-gradient(at 82% 18%, #6a4a86 0%, transparent 55%), radial-gradient(at 55% 85%, #1f6b5f 0%, transparent 60%);
}
:root[data-background='preset'][data-preset='dusk'] {
  --panel-mica-image: radial-gradient(at 20% 80%, #8a4a36 0%, transparent 60%), radial-gradient(at 78% 25%, #7a3f68 0%, transparent 55%), linear-gradient(135deg, #1c2340, #2b1d2a);
}
:root[data-background='preset'][data-preset='mist'] {
  --panel-mica-image: radial-gradient(at 30% 30%, #6f8fa8 0%, transparent 60%), radial-gradient(at 80% 70%, #8aa3b5 0%, transparent 55%), linear-gradient(160deg, #c8d6df, #9fb3c2);
}
:root[data-background='preset'][data-preset='slate'] {
  --panel-mica-image: radial-gradient(at 70% 20%, #4a5a6a 0%, transparent 60%), radial-gradient(at 25% 75%, #39424c 0%, transparent 55%), linear-gradient(180deg, #262d34, #1d2329);
}
:root[data-theme='light'][data-background='preset'] {
  --panel-mica-tint: rgba(243, 243, 243, 0.66);
}
@media (prefers-color-scheme: light) {
  :root[data-theme='system'][data-background='preset'] {
    --panel-mica-tint: rgba(243, 243, 243, 0.66);
  }
}

* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  min-width: 320px;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 20px;
  background: var(--panel-bg);
  color: var(--panel-text);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  display: grid;
  grid-template-rows: var(--panel-shell-header) minmax(0, 1fr);
  height: 100dvh;
  overflow: hidden;
}
a { color: inherit; text-decoration: none; touch-action: manipulation; }
a:focus-visible {
  outline: 2px solid var(--panel-ring);
  outline-offset: 2px;
  border-radius: var(--panel-radius-control);
}

.topbar {
  height: var(--panel-shell-header);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 20px;
  border-bottom: 1px solid var(--panel-divider);
  background: var(--panel-layer);
}
.topbar-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.brand-mark {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  flex-shrink: 0;
  display: block;
}
.brand-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--panel-text);
  white-space: nowrap;
}
.brand-sep {
  color: var(--panel-text-muted);
  font-size: 14px;
}
.brand-sub {
  font-size: 14px;
  font-weight: 600;
  color: var(--panel-text-secondary);
  white-space: nowrap;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--panel-radius-pill);
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  background: var(--panel-neutral-bg);
  color: var(--panel-neutral);
  border: 1px solid var(--panel-neutral-border);
  white-space: nowrap;
}
.badge svg { width: 12px; height: 12px; flex-shrink: 0; }
.topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.btn-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--panel-control-height);
  padding: 0 12px;
  border-radius: var(--panel-radius-control);
  border: 1px solid var(--panel-input-border);
  background: var(--panel-control-fill);
  color: var(--panel-text);
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  transition: background-color var(--motion-fast) var(--ease-move), border-color var(--motion-fast) var(--ease-move);
}
@media (hover: hover) {
  .btn-control:hover { background: var(--panel-hover); }
}
.btn-control:active {
  background: var(--panel-pressed);
  transition-duration: var(--motion-fade);
}
.btn-control svg { width: 14px; height: 14px; color: var(--panel-text-secondary); }

.shell-main {
  min-height: 0;
  background: var(--panel-layer);
  padding: 16px 24px 20px;
  display: flex;
  justify-content: center;
}
.content-col {
  width: 100%;
  max-width: 1200px;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  gap: 12px;
}
.page-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}
.page-header-copy { min-width: 0; flex: 1; }
.crumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-bottom: 6px;
  font-size: 12px;
  line-height: 16px;
  color: var(--panel-text-secondary);
}
.crumbs a {
  padding: 2px 6px;
  margin: -2px 0;
  border-radius: var(--panel-radius-control);
  color: var(--panel-text-secondary);
  transition: background-color var(--motion-fast) var(--ease-move), color var(--motion-fast) var(--ease-move);
}
@media (hover: hover) {
  .crumbs a:hover {
    background: var(--panel-hover);
    color: var(--panel-text);
  }
}
.crumbs .crumb-current {
  padding: 2px 6px;
  color: var(--panel-text);
  font-weight: 600;
}
.crumbs .crumb-sep {
  width: 12px;
  height: 12px;
  color: var(--panel-text-muted);
  flex-shrink: 0;
}
h1 {
  margin: 0;
  font-size: 28px;
  line-height: 36px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--panel-text);
  word-break: break-word;
}
.page-meta {
  margin: 4px 0 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  line-height: 20px;
  color: var(--panel-text-secondary);
}
.path-pill {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 16px;
  padding: 2px 8px;
  border-radius: var(--panel-radius-control);
  background: var(--panel-muted);
  border: 1px solid var(--panel-divider);
  color: var(--panel-text-secondary);
  word-break: break-all;
}

.surface-card {
  min-height: 0;
  overflow: auto;
  border-radius: var(--panel-radius-overlay);
  border: 1px solid var(--panel-card-stroke);
  background: var(--panel-card);
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
  line-height: 20px;
}
thead {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--panel-card-solid);
}
th {
  padding: 10px 12px;
  text-align: left;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--panel-text-secondary);
  border-bottom: 1px solid var(--panel-divider);
  white-space: nowrap;
}
tbody tr {
  height: 40px;
  border-bottom: 1px solid var(--panel-divider);
  transition: background-color var(--motion-fast) var(--ease-move);
}
tbody tr:last-child { border-bottom: none; }
@media (hover: hover) {
  tbody tr:hover { background: var(--panel-hover); }
}
td {
  padding: 6px 12px;
  vertical-align: middle;
  color: var(--panel-text);
  white-space: nowrap;
}
td.name-col {
  width: 100%;
  max-width: 0;
}
th.num, td.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--panel-text-secondary);
  padding-left: 16px;
}
th.time, td.time {
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--panel-text-muted);
  font-size: 12px;
  line-height: 16px;
  padding-left: 20px;
  padding-right: 16px;
}
.entry-link {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  height: 28px;
  color: var(--panel-text);
  font-weight: 500;
  transition: color var(--motion-fast) var(--ease-move);
}
@media (hover: hover) {
  .entry-link:hover { color: var(--accent-text); }
}
.entry-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--panel-text-secondary);
}
.entry-icon.is-dir { color: var(--accent-fill-default); }
.entry-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.entry-sub {
  font-size: 12px;
  color: var(--panel-text-muted);
  font-weight: 400;
}
.entry-dl {
  margin-left: auto;
  width: 16px;
  height: 16px;
  color: var(--panel-text-muted);
  opacity: 0;
  flex-shrink: 0;
  transition: opacity var(--motion-fast) var(--ease-move);
}
@media (hover: hover) {
  tbody tr:hover .entry-dl { opacity: 1; }
}
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 16px;
  text-align: center;
  color: var(--panel-text-muted);
}
.empty-state svg { width: 32px; height: 32px; opacity: 0.7; }
.empty-state p { margin: 0; font-size: 14px; }

::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--panel-border-strong); border: 3px solid transparent; border-radius: 999px; background-clip: content-box; }
::-webkit-scrollbar-corner { background: transparent; }

@media (max-width: 1023px) {
  body {
    height: auto;
    min-height: 100dvh;
    overflow: auto;
  }
  .topbar { padding: 0 16px; }
  .shell-main { padding: 16px; }
  .surface-card { overflow-x: auto; overflow-y: visible; }
}
@media (max-width: 639px) {
  h1 { font-size: 20px; line-height: 28px; }
  th.time, td.time { display: none; }
  .btn-control span { display: none; }
}
@media (prefers-reduced-transparency: reduce) {
  body::before { display: none; }
  :root { --panel-layer: #f3f3f3; --panel-card: #ffffff; }
  :root[data-theme='dark'] { --panel-layer: #202020; --panel-card: #2b2b2b; }
  @media (prefers-color-scheme: dark) {
    :root[data-theme='system'] { --panel-layer: #202020; --panel-card: #2b2b2b; }
  }
}
@media (forced-colors: active) {
  a:focus-visible { outline: 2px solid CanvasText; }
  tbody tr:hover { outline: 1px solid Highlight; }
}
</style>
</head>
<body>
<svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden">
  <symbol id="seamark-icon" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="sm-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#16202B"/><stop offset="100%" stop-color="#0E151C"/></linearGradient>
      <linearGradient id="sm-tower" x1="0" x2="1"><stop offset="0%" stop-color="#EEF3F7"/><stop offset="100%" stop-color="#D8E2EA"/></linearGradient>
      <linearGradient id="sm-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2F6E99"/><stop offset="100%" stop-color="#173449"/></linearGradient>
      <radialGradient id="sm-light"><stop offset="0%" stop-color="#54F0A3" stop-opacity=".85"/><stop offset="100%" stop-color="#54F0A3" stop-opacity="0"/></radialGradient>
      <clipPath id="sm-clip"><rect x="12" y="12" width="488" height="488" rx="110"/></clipPath>
    </defs>
    <rect x="12" y="12" width="488" height="488" rx="110" fill="url(#sm-bg)" stroke="#273541" stroke-width="3"/>
    <circle cx="256" cy="72" r="54" fill="url(#sm-light)"/>
    <polygon points="238,92 274,92 268,112 244,112" fill="#F4F7FA"/>
    <rect x="246" y="70" width="20" height="22" rx="4" fill="#46E89C"/>
    <path d="M226 112 L286 112 L314 318 Q316 334 302 334 L210 334 Q196 334 198 318 Z" fill="url(#sm-tower)"/>
    <rect x="186" y="318" width="140" height="30" rx="14" fill="url(#sm-tower)"/>
    <rect x="236" y="148" width="40" height="8" rx="4" fill="#C7D4DE"/>
    <rect x="232" y="188" width="48" height="8" rx="4" fill="#C7D4DE"/>
    <rect x="228" y="228" width="56" height="8" rx="4" fill="#C7D4DE"/>
    <rect x="224" y="268" width="64" height="8" rx="4" fill="#C7D4DE"/>
    <circle cx="242" cy="152" r="2.5" fill="#3FD68B"/>
    <circle cx="242" cy="192" r="2.5" fill="#3FD68B"/>
    <circle cx="242" cy="232" r="2.5" fill="#3FD68B"/>
    <circle cx="242" cy="272" r="2.5" fill="#3FD68B"/>
    <g clip-path="url(#sm-clip)">
      <path d="M0 336 C90 324 170 348 256 336 C342 324 422 348 512 336 L512 512 L0 512Z" fill="url(#sm-sea)"/>
      <path d="M0 336 C90 324 170 348 256 336 C342 324 422 348 512 336" fill="none" stroke="#5A9DCC" stroke-width="3" stroke-linecap="round" opacity=".75"/>
      <path d="M120 320 Q170 308 220 320 T320 320 T420 320" fill="none" stroke="#5A9DCC" stroke-width="2" opacity=".45" stroke-linecap="round"/>
    </g>
  </symbol>
  <symbol id="ic-folder" viewBox="0 0 24 24"><path fill="currentColor" d="M3.5 6.25V8h4.63q.31 0 .53-.22l1.53-1.53-1.53-1.53a.8.8 0 0 0-.53-.22H5.25c-.97 0-1.75.78-1.75 1.75m-1.5 0C2 4.45 3.46 3 5.25 3h2.88c.6 0 1.17.24 1.59.66l1.84 1.84h7.19c1.8 0 3.25 1.46 3.25 3.25v9c0 1.8-1.46 3.25-3.25 3.25H5.25A3.25 3.25 0 0 1 2 17.75zM3.5 9.5v8.25c0 .97.78 1.75 1.75 1.75h13.5c.97 0 1.75-.78 1.75-1.75v-9c0-.97-.78-1.75-1.75-1.75h-7.19L9.72 8.84c-.42.42-1 .66-1.6.66z"/></symbol>
  <symbol id="ic-file" viewBox="0 0 24 24"><path fill="currentColor" d="M8.75 11.5a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5zm0 2.75a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5zm0 2.75a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5zm4.84-14.41L19.4 8.4A2 2 0 0 1 20 9.83V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4c0-1.1.9-2 2-2h6.17c.52 0 1.05.22 1.42.59M18 20.5a.5.5 0 0 0 .5-.5V10H14a2 2 0 0 1-2-2V3.5H6a.5.5 0 0 0-.5.5v16c0 .27.22.5.5.5zm-.62-12L13.5 4.62V8c0 .28.22.5.5.5z"/></symbol>
  <symbol id="ic-archive" viewBox="0 0 24 24"><path fill="currentColor" d="M10.25 11a.75.75 0 0 0 0 1.5h3.5a.75.75 0 0 0 0-1.5zM3 5.25C3 4.01 4 3 5.25 3h13.5C19.99 3 21 4 21 5.25v1.5c0 .78-.4 1.47-1 1.87v8.63A3.75 3.75 0 0 1 16.25 21h-8.5A3.75 3.75 0 0 1 4 17.25V8.62c-.6-.4-1-1.09-1-1.87zM5.5 9v8.25c0 1.24 1 2.25 2.25 2.25h8.5c1.24 0 2.25-1 2.25-2.25V9zm-.25-4.5a.75.75 0 0 0-.75.75v1.5c0 .41.34.75.75.75h13.5c.41 0 .75-.34.75-.75v-1.5a.75.75 0 0 0-.75-.75z"/></symbol>
  <symbol id="ic-arrow-left" viewBox="0 0 24 24"><path fill="currentColor" d="M10.73 19.8a.75.75 0 0 0 1.04-1.1l-6.25-5.95h14.73a.75.75 0 0 0 0-1.5H5.52l6.25-5.95a.75.75 0 0 0-1.04-1.1l-7.42 7.08a1 1 0 0 0 0 1.44z"/></symbol>
  <symbol id="ic-chevron-right" viewBox="0 0 24 24"><path fill="currentColor" d="M8.47 4.22c-.3.3-.3.77 0 1.06L15.19 12l-6.72 6.72a.75.75 0 1 0 1.06 1.06l7.25-7.25c.3-.3.3-.77 0-1.06L9.53 4.22a.75.75 0 0 0-1.06 0"/></symbol>
  <symbol id="ic-lock" viewBox="0 0 24 24"><path fill="currentColor" d="M12 1a5 5 0 0 1 5 5v2.01c1.68.13 3 1.53 3 3.24v7.5c0 1.8-1.46 3.25-3.25 3.25h-9.5A3.25 3.25 0 0 1 4 18.75v-7.5a3.25 3.25 0 0 1 3-3.24V6a5 5 0 0 1 5-5M7.25 9.5c-.97 0-1.75.78-1.75 1.75v7.5c0 .97.78 1.75 1.75 1.75h9.5c.97 0 1.75-.78 1.75-1.75v-7.5c0-.97-.78-1.75-1.75-1.75zM12 13.75a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5M12 2.5A3.5 3.5 0 0 0 8.5 6v2h7V6A3.5 3.5 0 0 0 12 2.5"/></symbol>
  <symbol id="ic-download" viewBox="0 0 24 24"><path fill="currentColor" d="M18.25 20.5a.75.75 0 1 1 0 1.5h-13a.75.75 0 1 1 0-1.5zm-6.6-18.49h.1c.38 0 .7.28.74.64l.01.1v13.7l3.72-3.73a.75.75 0 0 1 .98-.07l.08.07c.27.27.3.68.07.98l-.07.08-5 5a.75.75 0 0 1-.97.07l-.09-.07-5-5a.75.75 0 0 1 .98-1.13l.08.07L11 16.43V2.76c0-.38.28-.7.65-.75h.1z"/></symbol>
  <symbol id="ic-inbox" viewBox="0 0 24 24"><path fill="currentColor" d="M6.25 3h11.5a3.25 3.25 0 0 1 3.24 3.07l.01.18v11.5a3.25 3.25 0 0 1-3.07 3.24l-.18.01H6.25a3.25 3.25 0 0 1-3.24-3.07L3 17.75V6.25a3.25 3.25 0 0 1 3.07-3.24zh11.5zM4.5 14.5v3.25c0 .92.7 1.67 1.6 1.74l.15.01h11.5c.92 0 1.67-.7 1.74-1.6l.01-.15V14.5h-3.82a3.75 3.75 0 0 1-3.48 3H12a3.75 3.75 0 0 1-3.63-2.81l-.04-.19zv3.25zm13.25-10H6.25c-.92 0-1.67.7-1.74 1.6l-.01.15V13H9c.38 0 .7.28.74.65l.01.1a2.25 2.25 0 0 0 4.5.15v-.15c0-.38.28-.7.65-.74L15 13h4.5V6.25c0-.92-.7-1.67-1.6-1.74z"/></symbol>
</svg>
<header class="topbar">
  <div class="topbar-brand">
    <svg class="brand-mark" viewBox="0 0 512 512" aria-hidden="true"><use href="#seamark-icon"/></svg>
    <span class="brand-title">Seamark</span>
    <span class="brand-sep" aria-hidden="true">/</span>
    <span class="brand-sub">{{.Copy.BrandSubtitle}}</span>
    <span class="badge"><svg aria-hidden="true"><use href="#ic-lock"/></svg>{{.Copy.ReadOnlyBadge}}</span>
  </div>
  <div class="topbar-actions">
    <a class="btn-control" href="/" title="{{.Copy.BackToPanel}}">
      <svg aria-hidden="true"><use href="#ic-arrow-left"/></svg>
      <span>{{.Copy.BackToPanel}}</span>
    </a>
  </div>
</header>
<main class="shell-main">
  <div class="content-col">
    <div class="page-header">
      <div class="page-header-copy">
        <nav class="crumbs" aria-label="{{.Copy.BreadcrumbLabel}}">
          {{range $i, $c := .Crumbs}}{{if $i}}<svg class="crumb-sep" aria-hidden="true"><use href="#ic-chevron-right"/></svg>{{end}}{{if $c.Current}}<span class="crumb-current" aria-current="page">{{$c.Label}}</span>{{else}}<a href="{{$c.Href}}">{{$c.Label}}</a>{{end}}{{end}}
        </nav>
        <h1>{{.Copy.RootTitle}}</h1>
        <p class="page-meta">
          <code class="path-pill">{{.DisplayPath}}</code>
          <span>{{.Copy.Summary}}</span>
        </p>
      </div>
    </div>
    <div class="surface-card">
      <table>
        <thead>
          <tr>
            <th scope="col">{{.Copy.ColName}}</th>
            <th scope="col" class="num">{{.Copy.ColSize}}</th>
            <th scope="col" class="time">{{.Copy.ColModified}}</th>
          </tr>
        </thead>
        <tbody>
          {{if .ParentHref}}
          <tr>
            <td class="name-col">
              <a class="entry-link" href="{{.ParentHref}}">
                <svg class="entry-icon" aria-hidden="true"><use href="#ic-arrow-left"/></svg>
                <span class="entry-name">..</span>
                <span class="entry-sub">{{.Copy.ParentDirLabel}}</span>
              </a>
            </td>
            <td class="num">—</td>
            <td class="time">—</td>
          </tr>
          {{end}}
          {{range .Entries}}
          <tr>
            <td class="name-col">
              <a class="entry-link" href="{{.Href}}"{{if not .IsDir}} title="{{$.Copy.DownloadHint}} {{.Name}}"{{end}}>
                {{if .IsDir}}
                <svg class="entry-icon is-dir" aria-hidden="true"><use href="#ic-folder"/></svg>
                {{else if .IsArchive}}
                <svg class="entry-icon" aria-hidden="true"><use href="#ic-archive"/></svg>
                {{else}}
                <svg class="entry-icon" aria-hidden="true"><use href="#ic-file"/></svg>
                {{end}}
                <span class="entry-name">{{.Name}}{{if .IsDir}}/{{end}}</span>
                {{if not .IsDir}}<svg class="entry-dl" aria-hidden="true"><use href="#ic-download"/></svg>{{end}}
              </a>
            </td>
            <td class="num">{{.Size}}</td>
            <td class="time">{{if .ModTimeISO}}<time datetime="{{.ModTimeISO}}">{{.ModTime}}</time>{{else}}{{.ModTime}}{{end}}</td>
          </tr>
          {{end}}
        </tbody>
      </table>
      {{if and (not .Entries) (not .ParentHref)}}
      <div class="empty-state">
        <svg aria-hidden="true"><use href="#ic-inbox"/></svg>
        <p>{{.Copy.EmptyRoot}}</p>
      </div>
      {{else if not .Entries}}
      <div class="empty-state">
        <svg aria-hidden="true"><use href="#ic-inbox"/></svg>
        <p>{{.Copy.EmptyDir}}</p>
      </div>
      {{end}}
    </div>
  </div>
</main>
<script nonce="{{.ScriptNonce}}">
(function () {
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  var nodes = document.querySelectorAll('time[datetime]');
  for (var i = 0; i < nodes.length; i++) {
    var iso = nodes[i].getAttribute('datetime');
    if (!iso) continue;
    var d = new Date(iso);
    if (isNaN(d.getTime())) continue;
    nodes[i].textContent =
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
})();
</script>
</body>
</html>
`))

func (h *Handler) serveDirHTML(w http.ResponseWriter, r *http.Request, relPath string) {
	f, err := h.fs.OpenFile(r.Context(), relPath, os.O_RDONLY, 0)
	if err != nil {
		if os.IsNotExist(err) {
			http.NotFound(w, r)
			return
		}
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	nonce := generateScriptNonce()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'nonce-"+nonce+"'")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}

	rawEntries, err := f.Readdir(-1)
	if err != nil && err != io.EOF {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	sort.Slice(rawEntries, func(i, j int) bool {
		if rawEntries[i].IsDir() != rawEntries[j].IsDir() {
			return rawEntries[i].IsDir()
		}
		return strings.ToLower(rawEntries[i].Name()) < strings.ToLower(rawEntries[j].Name())
	})

	dirCount := 0
	fileCount := 0
	entries := make([]htmlEntry, 0, len(rawEntries))
	for _, info := range rawEntries {
		name := info.Name()
		href := url.PathEscape(name)
		size := formatBytes(info.Size())
		if info.IsDir() {
			href += "/"
			size = "—"
			dirCount++
		} else {
			fileCount++
		}
		modTime := "—"
		modTimeISO := ""
		if !info.ModTime().IsZero() {
			utc := info.ModTime().UTC()
			modTime = utc.Format("2006-01-02 15:04:05 UTC")
			modTimeISO = utc.Format("2006-01-02T15:04:05Z")
		}
		entries = append(entries, htmlEntry{
			Name:       name,
			Href:       href,
			IsDir:      info.IsDir(),
			IsArchive:  !info.IsDir() && isArchiveFilename(name),
			Size:       size,
			ModTime:    modTime,
			ModTimeISO: modTimeISO,
		})
	}

	displayPath := Prefix + "/"
	if relPath != "/" {
		displayPath = Prefix + relPath + "/"
	}

	crumbs := []htmlCrumb{{Label: "webdav", Href: Prefix + "/", Current: relPath == "/"}}
	parentHref := ""
	heading := "webdav"
	if relPath != "/" {
		segments := strings.Split(strings.Trim(relPath, "/"), "/")
		built := Prefix
		for i, seg := range segments {
			if i == len(segments)-1 {
				parentHref = built + "/"
				heading = seg
			}
			built += "/" + url.PathEscape(seg)
			crumbs = append(crumbs, htmlCrumb{
				Label:   seg,
				Href:    built + "/",
				Current: i == len(segments)-1,
			})
		}
	}

	appearance := defaultAppearanceConfig()
	if h.styleProvider != nil {
		appearance = normalizeAppearanceConfig(h.styleProvider.WebDAVAppearance(r.Context()))
	}
	micaAttr := "off"
	if appearance.Mica {
		micaAttr = "on"
	}
	var thumbVarCSS template.CSS
	if appearance.Background == "image" && appearance.ThumbDataURL != "" {
		thumbVarCSS = template.CSS("--panel-mica-thumb: url('" + appearance.ThumbDataURL + "');")
	}

	lang := resolvePageLang(h.styleProvider, r)
	copyText := buildDirIndexCopy(lang, path.Base(heading), relPath == "/", dirCount, fileCount)

	var buf bytes.Buffer
	if err := dirIndexTemplate.Execute(&buf, htmlDirPage{
		Copy:        copyText,
		ThemeAttr:   appearance.ThemeMode,
		MicaAttr:    micaAttr,
		AccentAttr:  appearance.Accent,
		BgAttr:      appearance.Background,
		PresetAttr:  appearance.PresetID,
		ThumbVarCSS: thumbVarCSS,
		ScriptNonce: nonce,
		DisplayPath: displayPath,
		ParentHref:  parentHref,
		Crumbs:      crumbs,
		Entries:     entries,
	}); err != nil {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}

func formatBytes(size int64) string {
	if size < 0 {
		return "0 B"
	}
	units := []string{"B", "KiB", "MiB", "GiB", "TiB"}
	val := float64(size)
	idx := 0
	for val >= 1024 && idx < len(units)-1 {
		val /= 1024
		idx++
	}
	if idx == 0 {
		return fmt.Sprintf("%d B", size)
	}
	return fmt.Sprintf("%.1f %s", val, units[idx])
}
