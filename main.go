package main

import (
	_ "embed"
	"log"
	"runtime"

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

	flowService := NewFlowService()
	appService := NewAppService()
	aiService := NewAIService(flowService)
	mygo.Bind(flowService)
	mygo.Bind(appService)
	mygo.Bind(aiService)

	var mainWin *mygo.Window
	var floatWin *mygo.Window
	var tray *mygo.Tray
	var quitting bool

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

		openMainWindow := func() {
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
			mainWin.OnClose(func(e *mygo.CloseEvent) {
				// Minimize to system tray instead of exiting when clicking the close button.
				if !quitting && tray != nil {
					e.PreventDefault()
					mainWin.Hide()
				}
			})
			mainWin.OnClosed(func() {
				mainWin = nil
				if floatWin != nil {
					fw := floatWin
					floatWin = nil
					fw.Close()
				}
			})
		}

		minimizeToFloat := func() {
			if floatWin == nil {
				d := mygo.Screen.PrimaryDisplay()
				const orbSize = 72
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
					floatWin = nil
				})
			} else {
				floatWin.Show()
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
