package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
	"github.com/egoist/mygo/transfer"
)

// AppVersion is the fallback version used during local `go run` / dev runs.
// Packaged builds via `mygo build` inject the version from mygo.config.ts into mygo.App.Version().
const AppVersion = "0.3.0"

//go:embed CHANGELOG.md
var embeddedChangelog string

// AppInfo carries version, environment, and update status for the About & Updates view.
type AppInfo struct {
	Name             string `json:"name"`
	Version          string `json:"version"`
	BuildMode        string `json:"buildMode"`
	IsPackaged       bool   `json:"isPackaged"`
	OS               string `json:"os"`
	Arch             string `json:"arch"`
	GoVersion        string `json:"goVersion"`
	DataPath         string `json:"dataPath"`
	Changelog        string `json:"changelog"`
	UpdateEnabled    bool   `json:"updateEnabled"`
	UpdateHint       string `json:"updateHint"`
	AutoChecks       bool   `json:"autoChecks"`
	AutoDownloads    bool   `json:"autoDownloads"`
	LastCheck        string `json:"lastCheck"`
	AvailableVersion string `json:"availableVersion"`
}

// UpdateCheckResult describes the outcome of an explicit update check.
type UpdateCheckResult struct {
	Status  string `json:"status"` // "available" | "up-to-date" | "disabled" | "error"
	Message string `json:"message"`
	Version string `json:"version,omitempty"`
	Notes   string `json:"notes,omitempty"`
	Date    string `json:"date,omitempty"`
}

// UpdateProgressEvent reports download/install progress to the frontend.
type UpdateProgressEvent struct {
	Status     string  `json:"status"` // "downloading" | "installed" | "error"
	Downloaded int64   `json:"downloaded"`
	Total      int64   `json:"total"`
	Percent    float64 `json:"percent"`
	Message    string  `json:"message,omitempty"`
}

// Typed Go -> Frontend events.
var (
	UpdateProgress     = mygo.NewEvent[UpdateProgressEvent]("update-progress")
	UpdateStateChanged = mygo.NewEvent[AppInfo]("update-state-changed")
	NavigateView       = mygo.NewEvent[string]("navigate-view")
	PrinciplesChanged  = mygo.NewEvent[string]("principles-changed")
)

// AppService provides version, About metadata, update workflow, and window helpers.
type AppService struct {
	mu            sync.Mutex
	pendingUpdate *mygo.Update
	normalWidth   int
	normalHeight  int
	isCompact     bool

	minimizeToFloatFn  func()
	restoreFromFloatFn func()
	openCardWindowFn   func(id string)

	dragStartCursor mygo.Point
	dragStartX      int
	dragStartY      int
	dragMoved       bool

	restoreGraceUntil time.Time
}

func (a *AppService) isCompactMode() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.isCompact
}

func (a *AppService) markRestored() {
	a.mu.Lock()
	a.restoreGraceUntil = time.Now().Add(350 * time.Millisecond)
	a.mu.Unlock()
}

func (a *AppService) inRestoreGrace() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return time.Now().Before(a.restoreGraceUntil)
}

func NewAppService() *AppService {
	return &AppService{
		normalWidth:  1080,
		normalHeight: 740,
	}
}

func currentVersion() string {
	if v := strings.TrimSpace(mygo.App.Version()); v != "" {
		return v
	}
	return AppVersion
}

func (a *AppService) buildAppInfo() AppInfo {
	mode := "production"
	if mygo.IsDev() {
		mode = "dev"
	}
	dataPath := ""
	if dir, err := mygo.App.Path(mygo.PathUserData); err == nil {
		dataPath = filepath.Join(dir, "flowbook-data.json")
	}

	updateEnabled := mygo.Updater.Enabled()
	updateHint := "已启用签名自动更新（基于 MyGo Updater）"
	if !updateEnabled {
		if mygo.IsDev() {
			updateHint = "当前为开发运行模式，不支持在线自更新；使用 mygo build 并配置 mygo.config.ts 中的 updates 公钥与发布源后自动启用。"
		} else {
			updateHint = "当前安装包未配置签名更新源（请在 mygo.config.ts 中配置 updates.publicKey 与 github/url 后重新打包）。"
		}
	}

	lastCheckStr := ""
	if t := updater.LastCheck(); !t.IsZero() {
		lastCheckStr = t.Format(time.RFC3339)
	}
	autoChecks := updater.AutomaticChecks()
	autoDownloads := updater.AutomaticDownloads()
	availableVersion := updater.AvailableVersion()

	return AppInfo{
		Name:             "FlowBook",
		Version:          currentVersion(),
		BuildMode:        mode,
		IsPackaged:       mygo.App.IsPackaged(),
		OS:               runtime.GOOS,
		Arch:             runtime.GOARCH,
		GoVersion:        runtime.Version(),
		DataPath:         dataPath,
		Changelog:        embeddedChangelog,
		UpdateEnabled:    updateEnabled,
		UpdateHint:       updateHint,
		AutoChecks:       autoChecks,
		AutoDownloads:    autoDownloads,
		LastCheck:        lastCheckStr,
		AvailableVersion: availableVersion,
	}
}

// GetInfo returns version, environment, changelog, and update status.
func (a *AppService) GetInfo() AppInfo {
	return a.buildAppInfo()
}

// CheckUpdates checks the configured signed update feed for a newer version.
func (a *AppService) CheckUpdates(ctx context.Context) UpdateCheckResult {
	if !mygo.Updater.Enabled() {
		info := a.buildAppInfo()
		return UpdateCheckResult{
			Status:  "disabled",
			Message: info.UpdateHint,
		}
	}

	up, err := mygo.Updater.Check(ctx)
	if err != nil {
		if errors.Is(err, mygo.ErrUpdatesDisabled) {
			return UpdateCheckResult{
				Status:  "disabled",
				Message: "当前构建未启用自动更新",
			}
		}
		return UpdateCheckResult{
			Status:  "error",
			Message: fmt.Sprintf("检查更新失败：%v", err),
		}
	}

	a.mu.Lock()
	a.pendingUpdate = up
	a.mu.Unlock()

	if up == nil {
		return UpdateCheckResult{
			Status:  "up-to-date",
			Message: fmt.Sprintf("当前已是最新版本 v%s", currentVersion()),
			Version: currentVersion(),
		}
	}

	dateStr := ""
	if !up.Date.IsZero() {
		dateStr = up.Date.Format("2006-01-02")
	}
	return UpdateCheckResult{
		Status:  "available",
		Message: fmt.Sprintf("发现新版本 v%s", up.Version),
		Version: up.Version,
		Notes:   up.Notes,
		Date:    dateStr,
	}
}

// InstallUpdate downloads, verifies, and installs the pending update found by CheckUpdates.
func (a *AppService) InstallUpdate(ctx context.Context) error {
	a.mu.Lock()
	up := a.pendingUpdate
	a.mu.Unlock()
	if up == nil {
		return errors.New("当前没有可安装的更新，请先检查更新")
	}

	UpdateProgress.Broadcast(UpdateProgressEvent{
		Status:  "downloading",
		Message: fmt.Sprintf("正在下载并校验 v%s…", up.Version),
	})

	err := up.Install(ctx, func(downloaded, total int64) {
		pct := 0.0
		if total > 0 {
			pct = float64(downloaded) / float64(total) * 100
		}
		UpdateProgress.Broadcast(UpdateProgressEvent{
			Status:     "downloading",
			Downloaded: downloaded,
			Total:      total,
			Percent:    pct,
			Message:    fmt.Sprintf("正在下载 v%s (%.0f%%)", up.Version, pct),
		})
	})
	if err != nil {
		UpdateProgress.Broadcast(UpdateProgressEvent{
			Status:  "error",
			Message: fmt.Sprintf("安装更新失败：%v", err),
		})
		return err
	}

	UpdateProgress.Broadcast(UpdateProgressEvent{
		Status:  "installed",
		Percent: 100,
		Message: fmt.Sprintf("v%s 已安装完成，重启应用即可生效", up.Version),
	})
	return nil
}

// Relaunch restarts FlowBook to launch into a newly installed version.
func (a *AppService) Relaunch() {
	mygo.App.Relaunch()
}

// OpenUpdaterWindow opens MyGo's built-in Sparkle-style update dialog.
func (a *AppService) OpenUpdaterWindow() {
	updater.CheckForUpdates()
}

// SetUpdatePreferences saves background update check and download preferences.
func (a *AppService) SetUpdatePreferences(autoChecks, autoDownloads bool) AppInfo {
	updater.SetAutomaticChecks(autoChecks)
	updater.SetAutomaticDownloads(autoDownloads)
	info := a.buildAppInfo()
	UpdateStateChanged.Broadcast(info)
	return info
}

// SetAlwaysOnTop pins or unpins the caller window above other apps.
func (a *AppService) SetAlwaysOnTop(ctx context.Context, on bool) bool {
	win := mygo.CallerWindow(ctx)
	if win == nil {
		return false
	}
	win.SetAlwaysOnTop(on)
	return win.IsAlwaysOnTop()
}

// IsAlwaysOnTop reports whether the caller window is pinned on top.
func (a *AppService) IsAlwaysOnTop(ctx context.Context) bool {
	win := mygo.CallerWindow(ctx)
	if win == nil {
		return false
	}
	return win.IsAlwaysOnTop()
}

// SetCompactMode toggles between the full workspace and a narrow focus strip.
func (a *AppService) SetCompactMode(ctx context.Context, compact bool) bool {
	win := mygo.CallerWindow(ctx)
	if win == nil {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()

	if compact && !a.isCompact {
		w, h := win.Size()
		if w > 520 {
			a.normalWidth = w
			a.normalHeight = h
		}
		if win.IsMaximized() {
			win.Unmaximize()
		}
		win.SetMinimumSize(340, 440)
		win.SetSize(400, 680)
		a.isCompact = true
		a.restoreGraceUntil = time.Now().Add(350 * time.Millisecond)
	} else if !compact && a.isCompact {
		w, h := a.normalWidth, a.normalHeight
		if w < 800 {
			w = 1080
		}
		if h < 560 {
			h = 740
		}
		win.SetMinimumSize(360, 480)
		win.SetSize(w, h)
		a.isCompact = false
	}
	return a.isCompact
}

// OpenExternal opens an http(s) URL in the default system browser.
func (a *AppService) OpenExternal(rawURL string) error {
	return mygo.Shell.OpenExternal(rawURL)
}

// CopyText writes plain text to the native OS clipboard.
func (a *AppService) CopyText(text string) error {
	return mygo.Clipboard.Write(transfer.TextData(text))
}

// ReadClipboardText reads plain text from the native OS clipboard.
func (a *AppService) ReadClipboardText() (string, error) {
	b, err := mygo.Clipboard.ReadFormat(transfer.Text)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// MinimizeToFloat hides the main window and shows the floating desktop orb icon.
func (a *AppService) MinimizeToFloat() {
	a.mu.Lock()
	fn := a.minimizeToFloatFn
	a.mu.Unlock()
	if fn != nil {
		fn()
	}
}

// RestoreFromFloat hides the floating desktop orb and brings the main window back to focus.
func (a *AppService) RestoreFromFloat() {
	a.mu.Lock()
	fn := a.restoreFromFloatFn
	a.mu.Unlock()
	if fn != nil {
		fn()
	}
}

// BeginFloatDrag captures the initial cursor and floating window coordinates in DIPs.
func (a *AppService) BeginFloatDrag(ctx context.Context) {
	win := mygo.CallerWindow(ctx)
	if win == nil {
		return
	}
	cur := mygo.Screen.CursorScreenPoint()
	x, y := win.Position()
	a.mu.Lock()
	a.dragStartCursor = cur
	a.dragStartX = x
	a.dragStartY = y
	a.dragMoved = false
	a.mu.Unlock()
}

// UpdateFloatDrag moves the floating window smoothly with the cursor and returns whether dragging occurred.
func (a *AppService) UpdateFloatDrag(ctx context.Context) bool {
	win := mygo.CallerWindow(ctx)
	if win == nil {
		return false
	}
	cur := mygo.Screen.CursorScreenPoint()
	a.mu.Lock()
	dx := cur.X - a.dragStartCursor.X
	dy := cur.Y - a.dragStartCursor.Y
	if !a.dragMoved && (dx > 3 || dx < -3 || dy > 3 || dy < -3) {
		a.dragMoved = true
	}
	moved := a.dragMoved
	nx := a.dragStartX + dx
	ny := a.dragStartY + dy
	a.mu.Unlock()
	if moved {
		win.SetPosition(nx, ny)
	}
	return moved
}

// OpenPrincipleWindow opens (or focuses) a standalone desktop sticky-note window for a methodology card.
func (a *AppService) OpenPrincipleWindow(id string) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	a.mu.Lock()
	fn := a.openCardWindowFn
	a.mu.Unlock()
	if fn != nil {
		fn(id)
	}
}

// CloseCurrentWindow closes the caller window (used by frameless sticky-note pop-out windows).
func (a *AppService) CloseCurrentWindow(ctx context.Context) {
	win := mygo.CallerWindow(ctx)
	if win != nil {
		win.Close()
	}
}

// EndFloatDrag finishes a drag gesture and reports whether the pointer actually dragged (vs clicked).
func (a *AppService) EndFloatDrag() bool {
	a.mu.Lock()
	moved := a.dragMoved
	a.dragMoved = false
	a.mu.Unlock()
	return moved
}
