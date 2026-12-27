package main

import (
	_ "embed"
	"log"
	"net/url"
	"runtime"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
)

//go:embed resources/tray-icon.png
var trayIconPNG []byte

func main() {
	app := mygo.App
	app.SetName("FlowBook")
	if app.Version() == "" {
		app.SetVersion(AppVersion)
	}

	if !app.RequestSingleInstanceLock() {
		return
	}

	mygo.Use(updater.New(updater.Options{
		Language: "zh-Hans",
	}))
	mygo.BindWindowControls()
	registerImageProtocol()

	flowService := NewFlowService()
	appService := NewAppService()
	aiService := NewAIService(flowService)
	mygo.Bind(flowService)
	mygo.Bind(appService)
	mygo.Bind(aiService)

	var winMu sync.Mutex
	var mainWin *mygo.Window
	var floatWin *mygo.Window
	cardWins := map[string]*mygo.Window{}
	var tray *mygo.Tray
	var quitting bool

	ensureFloatVisible := func(w *mygo.Window, size int) {
		if w == nil {
			return
		}
		x, y := w.Position()
		cx, cy := x+size/2, y+size/2
		visible := false
		for _, d := range mygo.Screen.Displays() {
			wa := d.WorkArea
			if cx >= wa.X && cx <= wa.X+wa.Width && cy >= wa.Y && cy <= wa.Y+wa.Height {
				visible = true
				break
			}
		}
		if !visible {
			wa := mygo.Screen.PrimaryDisplay().WorkArea
			w.SetPosition(wa.X+wa.Width-size-24, wa.Y+wa.Height-size-72)
		}
	}

	app.OnBeforeQuit(func(*mygo.QuitEvent) {
		quitting = true
	})
	app.OnQuitCanceled(func() {
		quitting = false
	})

	app.WhenReady(func() {
		updater.OnChange(func() {
			UpdateStateChanged.Broadcast(appService.buildAppInfo())
		})

		var minimizeToFloat func()

		openMainWindow := func() {
			winMu.Lock()
			defer winMu.Unlock()
			appService.markRestored()
			if floatWin != nil {
				floatWin.Hide()
			}
			if mainWin != nil {
				mainWin.Show()
				mainWin.Restore()
				mainWin.Focus()
				return
			}
			mainWin = mygo.NewWindow(mygo.WindowOptions{
				Title:           "FlowBook",
				Width:           1080,
				Height:          740,
				MinWidth:        360,
				MinHeight:       480,
				TitleBarStyle:   mygo.TitleBarHidden,
				TitleBarHeight:  44,
				BackgroundColor: "light-dark(#f5f6f8, #111318)",
				StateKey:        "main",
				URL:             "/",
			})
			mainWin.OnBlur(func() {
				// In mini/compact mode (when not pinned and not minimized), clicking outside collapses to the floating orb.
				if quitting || !appService.isCompactMode() || appService.inRestoreGrace() {
					return
				}
				go func() {
					time.Sleep(150 * time.Millisecond)
					if quitting || !appService.isCompactMode() || appService.inRestoreGrace() {
						return
					}
					winMu.Lock()
					mw := mainWin
					winMu.Unlock()
					if mw == nil {
						return
					}
					if mw.IsVisible() && !mw.IsMinimized() && !mw.IsFocused() && !mw.IsAlwaysOnTop() && minimizeToFloat != nil {
						minimizeToFloat()
					}
				}()
			})
			mainWin.OnClose(func(e *mygo.CloseEvent) {
				// Minimize to system tray instead of exiting when clicking the close button.
				if !quitting && tray != nil {
					e.PreventDefault()
					mainWin.Hide()
				}
			})
			mainWin.OnClosed(func() {
				winMu.Lock()
				mainWin = nil
				fw := floatWin
				floatWin = nil
				var cws []*mygo.Window
				for k, w := range cardWins {
					cws = append(cws, w)
					delete(cardWins, k)
				}
				winMu.Unlock()
				if fw != nil {
					fw.Close()
				}
				for _, w := range cws {
					w.Close()
				}
			})
		}

		openCardWindow := func(cardID string) {
			winMu.Lock()
			if existing, ok := cardWins[cardID]; ok && existing != nil {
				winMu.Unlock()
				existing.Show()
				existing.Restore()
				existing.Focus()
				return
			}
			// Stagger newly popped sticky notes slightly so multiple notes don't overlap identically.
			offset := len(cardWins) * 26
			d := mygo.Screen.PrimaryDisplay().WorkArea
			const cardW, cardH = 330, 420
			x := d.X + d.Width - cardW - 40 - offset
			y := d.Y + 80 + offset
			if x < d.X+20 {
				x = d.X + 40
			}
			if y+cardH > d.Y+d.Height-20 {
				y = d.Y + 40
			}
			w := mygo.NewWindow(mygo.WindowOptions{
				Title:           "FlowBook · 便签",
				URL:             "/?mode=card&id=" + url.QueryEscape(cardID),
				Width:           cardW,
				Height:          cardH,
				MinWidth:        240,
				MinHeight:       220,
				X:               x,
				Y:               y,
				Frameless:       true,
				AlwaysOnTop:     true,
				BackgroundColor: "light-dark(#fef9c3, #2b2718)",
				StateKey:        "card-" + cardID,
			})
			cardWins[cardID] = w
			winMu.Unlock()

			w.OnClosed(func() {
				winMu.Lock()
				if cardWins[cardID] == w {
					delete(cardWins, cardID)
				}
				winMu.Unlock()
			})
		}

		flowService.mu.Lock()
		flowService.onPrinciplesChanged = func(id string, deleted bool) {
			PrinciplesChanged.Broadcast(id)
			if deleted && id != "" {
				winMu.Lock()
				cw := cardWins[id]
				delete(cardWins, id)
				winMu.Unlock()
				if cw != nil {
					cw.Close()
				}
			}
		}
		flowService.mu.Unlock()

		minimizeToFloat = func() {
			winMu.Lock()
			defer winMu.Unlock()
			const orbSize = 72
			if floatWin == nil {
				d := mygo.Screen.PrimaryDisplay()
				x := d.WorkArea.X + d.WorkArea.Width - orbSize - 24
				y := d.WorkArea.Y + d.WorkArea.Height - orbSize - 72
				floatWin = mygo.NewWindow(mygo.WindowOptions{
					Title:           "FlowBook",
					URL:             "/?mode=orb",
					Width:           orbSize,
					Height:          orbSize,
					X:               x,
					Y:               y,
					Frameless:       true,
					Transparent:     true,
					AlwaysOnTop:     true,
					SkipTaskbar:     true,
					DisableShadow:   true,
					DisableResize:   true,
					BackgroundColor: "transparent",
					StateKey:        "float-orb",
				})
				floatWin.OnClosed(func() {
					winMu.Lock()
					floatWin = nil
					winMu.Unlock()
				})
				ensureFloatVisible(floatWin, orbSize)
				floatWin.SetAlwaysOnTop(true)
			} else {
				ensureFloatVisible(floatWin, orbSize)
				floatWin.Show()
				floatWin.SetAlwaysOnTop(true)
			}
			if mainWin != nil {
				mainWin.Hide()
			}
		}

		toggleFloatOrb := func() {
			if floatWin != nil && floatWin.IsVisible() {
				openMainWindow()
			} else {
				minimizeToFloat()
			}
		}

		appService.mu.Lock()
		appService.minimizeToFloatFn = minimizeToFloat
		appService.restoreFromFloatFn = openMainWindow
		appService.openCardWindowFn = openCardWindow
		appService.mu.Unlock()

		app.OnSecondInstance(func(_ []string, _ string) {
			openMainWindow()
		})

		// System tray (bottom-right notification area on Windows):
		// Left-click toggles main window; right-click opens native tray menu.
		trayMenu := mygo.NewMenu([]*mygo.MenuItem{
			{
				Label: "显示主窗口",
				Click: func(*mygo.MenuItem, *mygo.Window) { openMainWindow() },
			},
			{
				Label: "切换桌面悬浮图标",
				Click: func(*mygo.MenuItem, *mygo.Window) { toggleFloatOrb() },
			},
			mygo.Separator(),
			{
				Label: "设置与关于",
				Click: func(*mygo.MenuItem, *mygo.Window) {
					openMainWindow()
					NavigateView.Broadcast("about")
				},
			},
			updater.MenuItem(),
			mygo.Separator(),
			{
				Label: "退出 FlowBook",
				Click: func(*mygo.MenuItem, *mygo.Window) {
					quitting = true
					app.Quit()
				},
			},
		})

		var err error
		trayOpts := mygo.TrayOptions{
			ID:      "flowbook-tray",
			Icon:    trayIconPNG,
			ToolTip: "FlowBook · 点击显示/隐藏，右键打开菜单",
		}
		if runtime.GOOS == "linux" {
			trayOpts.Menu = trayMenu
		}
		tray, err = mygo.NewTray(trayOpts)
		if err != nil {
			log.Println("tray:", err)
		} else {
			tray.OnClick(func() {
				if mainWin != nil && mainWin.IsVisible() && !mainWin.IsMinimized() {
					mainWin.Hide()
				} else {
					openMainWindow()
				}
			})
			tray.OnRightClick(func() {
				tray.SetMenu(trayMenu)
				tray.PopUpMenu()
				tray.SetMenu(nil)
			})
		}

		helpSubmenu := []*mygo.MenuItem{
			{
				Label: "关于 FlowBook",
				Click: func(*mygo.MenuItem, *mygo.Window) {
					openMainWindow()
					NavigateView.Broadcast("about")
				},
			},
			updater.MenuItem(),
		}

		var menuItems []*mygo.MenuItem
		if runtime.GOOS == "darwin" {
			menuItems = append(menuItems,
				&mygo.MenuItem{
					Label: "FlowBook",
					Submenu: []*mygo.MenuItem{
						{
							Label: "关于 FlowBook",
							Click: func(*mygo.MenuItem, *mygo.Window) {
								openMainWindow()
								NavigateView.Broadcast("about")
							},
						},
						updater.MenuItem(),
						mygo.Separator(),
						{Role: mygo.RoleQuit},
					},
				},
				&mygo.MenuItem{Role: mygo.RoleEditMenu},
			)
		}

		menuItems = append(menuItems,
			&mygo.MenuItem{Role: mygo.RoleViewMenu},
			&mygo.MenuItem{Role: mygo.RoleWindowMenu},
			&mygo.MenuItem{Label: "帮助", Submenu: helpSubmenu},
		)

		app.SetMenu(mygo.NewMenu(menuItems))
		openMainWindow()

		app.OnActivate(func(hasVisibleWindows bool) {
			if !hasVisibleWindows {
				openMainWindow()
			}
		})
	})

	// Keep running in the system tray when windows are hidden.
	app.OnWindowAllClosed(func() {
		if quitting || (runtime.GOOS != "darwin" && tray == nil) {
			app.Quit()
		}
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
