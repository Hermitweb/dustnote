//! DustNote Desktop 入口库
//!
//! - 注册系统托盘（显示同步状态）
//! - 注册全局快捷键（Ctrl+Shift+M 唤起主窗口）
//! - 注册 autostart 启动项
//! - 启动时静默运行（如果传了 --silent）
//! - 应用内更新（检查走自建 manifest，下载 NSIS 包 + SHA-256 校验后启动向导）
//! - 与 Web 端共享前端 bundle

use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};
use tauri_plugin_autostart::MacosLauncher;
#[cfg(desktop)]
use tauri_plugin_global_shortcut::ShortcutState;

// 桌面快捷方式中文名（Windows）：中文系统首启把 DustNote.lnk 重命名为「尘渊笔记.lnk」
#[cfg(target_os = "windows")]
mod desktop_shortcut;

/// 系统托盘句柄（供 set_tray_tooltip 命令更新 tooltip，展示同步状态）
struct TrayState(Mutex<Option<TrayIcon>>);

/// 窗口内容保护（防截屏）状态。
///
/// - `applied`：最后一次实际下发给系统的 `SetWindowDisplayAffinity` 值
/// - `desired`：前端期望值（窗口隐藏/最小化时只记期望值，不下发）
///
/// 幂等下发有两个原因：启动时 Rust setup 已设 `true`，前端挂载又会按偏好设置一次；
/// 且 Windows 上对隐藏窗口调用 SetWindowDisplayAffinity 会把窗口重新画到屏幕上，
/// 对已是目标值的窗口重复调用同样会触发 DWM 副作用。
struct ContentProtection(Mutex<ContentProtectionState>);

#[derive(Default, Clone, Copy)]
struct ContentProtectionState {
    applied: Option<bool>,
    desired: Option<bool>,
}

// ============================================================================
// 应用内更新（v2.5.19 起，替代 Velopack）
//
// 策略：检查走自建服务器 /api/v1/update-manifest（web 层 useUpdateCheck 已接），
// 下载走 GitHub Releases 直链（releases/download 域走 CDN，不受 api.github.com
// 未认证 60 次/小时限流约束）。下载完成后校验 SHA-256（manifest 携带哈希，
// 供应链防护：文件被替换时拒绝执行），再启动 NSIS 安装向导由用户接管升级。
// ============================================================================

/// 允许的安装包下载地址前缀（白名单防 SSRF/任意 URL 下载）
const INSTALLER_URL_PREFIX: &str =
    "https://github.com/Hermitweb/dustnote/releases/download/";

/// 当前应用版本（tauri.conf.json 的 version 经 CARGO_PKG_VERSION 注入）
#[tauri::command]
fn app_version() -> Result<String, String> {
    Ok(env!("CARGO_PKG_VERSION").to_string())
}

/// 本机 CPU 架构（std::env::consts::ARCH：x86_64 / aarch64），前端据此
/// 从 update-manifest 选择对应架构的安装包（Windows UA 在 ARM64 上会
/// 伪装 x64，不能依赖 navigator 判断）
#[tauri::command]
fn app_arch() -> Result<String, String> {
    Ok(std::env::consts::ARCH.to_string())
}

/// 流式下载更新安装包到临时目录，校验 SHA-256 后启动 NSIS 安装向导。
/// 进度经 `updater://download-progress` 事件（0-100）推送给前端。
///
/// 白名单由前端下发（allowed_prefixes：GitHub Releases 前缀 + 用户配置的
/// 服务器 origin）——manifest 本就来自该服务器，产物已切到自托管下载，
/// 固定 GitHub 前缀会让服务器直链被拒。缺省回退到 GitHub 前缀（兼容旧调用）。
#[tauri::command]
async fn download_and_run_installer(
    app: tauri::AppHandle,
    url: String,
    expected_sha256: Option<String>,
    allowed_prefixes: Option<Vec<String>>,
) -> Result<String, String> {
    use std::io::Write;
    use sha2::Digest;

    let prefixes = allowed_prefixes
        .unwrap_or_else(|| vec![INSTALLER_URL_PREFIX.to_string()]);
    let allowed = prefixes
        .iter()
        .any(|p| !p.is_empty() && url.starts_with(p.as_str()));
    if !allowed {
        return Err("非法的下载地址".into());
    }

    // 显式超时：reqwest 默认客户端**没有超时**，CDN 连接半开（有 TCP 连接、
    // 不再吐字节）会让这个 async 任务永久挂起，前端进度条停在原处且无法取消。
    // connect_timeout 管建连，read_timeout 管「两个数据块之间」的空档。
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .read_timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("初始化下载客户端失败：{}", e))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载失败：{}", e))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败：HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);

    // SHA-256 期望值:fail-closed——服务端自托管清单必带真实哈希,缺失视为
    // 异常(防降级到无校验执行安装包)
    let expected = expected_sha256
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "安装包缺少 SHA-256 校验值，已取消更新".to_string())?;
    let expected_hex = expected
        .strip_prefix("sha256:")
        .unwrap_or(&expected)
        .to_lowercase();

    // 随机临时文件名 + create_new:固定路径存在本机抢占/预置风险
    let unique: u64 = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("DustNote-setup-{unique:x}.exe"));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| format!("写入临时文件失败：{}", e))?;
    let mut hasher = sha2::Sha256::new();
    let mut stream = resp;
    let mut received: u64 = 0;
    while let Some(chunk) = stream.chunk().await.map_err(|e| format!("下载中断：{}", e))? {
        hasher.update(&chunk);
        file.write_all(&chunk)
            .map_err(|e| format!("写入临时文件失败：{}", e))?;
        received += chunk.len() as u64;
        if total > 0 {
            let pct = ((received as f64 / total as f64) * 100.0) as i16;
            let _ = app.emit("updater://download-progress", pct);
        }
    }
    file.flush().ok();
    drop(file);

    // SHA-256 校验：不匹配即删除并拒绝
    let actual_hex = format!("{:x}", hasher.finalize());
    if actual_hex != expected_hex {
        let _ = std::fs::remove_file(&tmp);
        return Err("安装包校验失败（SHA-256 不匹配），已取消更新".into());
    }

    // 用系统关联程序启动安装向导（经 opener 插件,与直接 spawn 等价;
    // 当前应用保持运行,用户完成向导后手动重启生效）
    tauri_plugin_opener::open_path(tmp.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("启动安装程序失败：{}", e))?;

    Ok(tmp.to_string_lossy().to_string())
}

// ============================================================================
// 应用内更新（替代 Velopack）结束
// ============================================================================


// ============================================================================
// 既有命令
// ============================================================================

/// 恢复主窗口：解除最小化 → 显示 → 聚焦，并补下发隐藏期间挂起的内容保护设置。
///
/// 只调 `show()`+`set_focus()` 对最小化窗口无效：Windows 上 tao 的 `show()` 仅在
/// 可见标志变化时才 `ShowWindow(SW_SHOW)`，最小化窗口的可见标志本就为 true
/// （diff 为空，什么都不做）；`set_focus()` 在 `is_minimized` 时也直接跳过。
/// 结果是最小化之后托盘/快捷键/单实例/命令全都拉不回窗口，必须先
/// `unminimize()` 走 `SW_RESTORE`。
fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        apply_pending_content_protection(app);
        // 显示指令在非主线程（单实例回调等）是异步派发到事件循环的，
        // 稍后再补一次挂起的内容保护设置，确保窗口真正可见后才下发
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            apply_pending_content_protection(&app2);
        });
    }
}

/// 窗口隐藏/最小化期间只记录了内容保护期望值，窗口真正显示时把没下发的补上。
fn apply_pending_content_protection(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<ContentProtection>() else {
        return;
    };
    let desired = match state.0.lock() {
        Ok(s) => s.desired,
        Err(_) => return,
    };
    let Some(desired) = desired else { return };
    match state.0.lock() {
        Ok(s) if s.applied == Some(desired) => return,
        Err(_) => return,
        _ => {}
    }
    if let Some(w) = app.get_webview_window("main") {
        if !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false) {
            return;
        }
        if w.set_content_protected(desired).is_ok() {
            if let Ok(mut s) = state.0.lock() {
                s.applied = Some(desired);
            }
        }
    }
}

/// 防御：个别 Windows 环境下切换 display affinity 后窗口会被系统置为最小化，
/// 而最小化后托盘/快捷键都拉不回来（见 restore_main_window 注释）。
/// 该命令只在可见窗口被调用（设置页开关/启动恢复）；发现异常最小化立即还原。
fn heal_if_minimized(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_minimized().unwrap_or(false) {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    restore_main_window(&app);
}

/// 弹出原生保存对话框，将内容写入用户选择的路径
///
/// 供前端导出备份/批量导出使用：避免 fs 插件 scope 配置的复杂性，
/// 直接在 Rust 侧完成「对话框 + 写文件」全流程。
///
/// 返回值：
/// - `Some(path)` — 用户选择了路径并写入成功
/// - `None` — 用户取消了保存对话框
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn save_file_dialog(
    app: tauri::AppHandle,
    filename: String,
    content: Vec<u8>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    // S83: 校验 filename，防止路径穿越
    let filename = std::path::Path::new(&filename)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("export.bin")
        .to_string();
    // S84: 限制导出文件大小
    if content.len() > 500 * 1024 * 1024 {
        return Err("file too large (max 500MB)".into());
    }

    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || {
        let path = app_clone
            .dialog()
            .file()
            .add_filter("DustNote", &["json", "zip", "md", "html"])
            .set_file_name(&filename)
            .blocking_save_file();

        match path {
            Some(file_path) => {
                // FilePath → PathBuf：dialog 插件返回 FilePath 枚举（Path 或 Url 变体），
                // 需调用 into_path() 转换为 PathBuf 才能传给 std::fs::write
                let path = file_path.into_path().map_err(|e| e.to_string())?;
                let path_str = path.to_string_lossy().into_owned();
                std::fs::write(&path, &content).map_err(|e| e.to_string())?;
                Ok(Some(path_str))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|e| format!("save dialog task failed: {}", e))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
async fn save_file_dialog(
    _app: tauri::AppHandle,
    _filename: String,
    _content: Vec<u8>,
) -> Result<Option<String>, String> {
    Err("save dialog not supported on mobile".into())
}

/// 更新系统托盘 tooltip（roadmap M4「托盘显示已同步 N 条」）。
/// 前端在待同步计数变化时调用；失败静默（不影响主流程）。
#[cfg(desktop)]
#[tauri::command]
fn set_tray_tooltip(app: tauri::AppHandle, tooltip: String) -> Result<(), String> {
    let state = app.state::<TrayState>();
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(tray) = guard.as_ref() {
        tray.set_tooltip(Some(tooltip)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 截屏开关(用户可配置,默认启动时 content_protected=true):
/// SetWindowDisplayAffinity 使窗口内容对截屏/录屏 API 隐形(security.md §3.6)。
/// 设置页「允许截屏」开关调用;true=恢复防护。
#[tauri::command]
fn set_content_protected(app: tauri::AppHandle, protected: bool) -> Result<(), String> {
    let Some(w) = app.get_webview_window("main") else {
        return Ok(());
    };
    let was_minimized = w.is_minimized().unwrap_or(false);
    let was_visible = w.is_visible().unwrap_or(true);
    let state = app.state::<ContentProtection>();
    {
        let mut s = state.0.lock().map_err(|e| e.to_string())?;
        s.desired = Some(protected);
        // 幂等：已是目标值就不再下发（启动时 Rust setup 已设 true，前端挂载
        // 还会按偏好再设置一次）；窗口隐藏/最小化时也不下发——Windows 上
        // 对隐藏窗口切 affinity 会把窗口重新画出来，等显示时由
        // restore_main_window() 补上。
        if s.applied == Some(protected) || !was_visible || was_minimized {
            return Ok(());
        }
        w.set_content_protected(protected).map_err(|e| e.to_string())?;
        s.applied = Some(protected);
    }
    // 防御：切换 affinity 后窗口若被系统置为最小化，必须立即还原（否则用户
    // 无法再从托盘/快捷键拉回窗口）；系统最小化可能是异步的，短延时再兜底查一次。
    if was_visible && !was_minimized {
        heal_if_minimized(&app);
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            heal_if_minimized(&app2);
        });
    }
    Ok(())
}

/// 按语言重建托盘菜单(zh → 中文;其余英文)。web 端语言初始化/切换时调用。
#[tauri::command]
fn set_tray_menu_lang(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    let state = app.state::<TrayState>();
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(tray) = guard.as_ref() {
        let zh = lang.starts_with("zh");
        let show_label = if zh { "显示尘渊笔记" } else { "Show DustNote" };
        let quit_label = if zh { "退出尘渊笔记" } else { "Quit DustNote" };
        let show_i = MenuItem::with_id(&app, "show", show_label, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        let quit_i = MenuItem::with_id(&app, "quit", quit_label, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        let menu = Menu::with_items(&app, &[&show_i, &quit_i]).map_err(|e| e.to_string())?;
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // 单实例运行（仅桌面平台）：第二个实例启动时唤起并聚焦已有窗口
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            restore_main_window(app);
        }));
    }

    builder
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--silent"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 不设原生菜单栏（用户要求去掉 File/Edit/View/Help 行）：
            // 退出走托盘右键/窗口关闭；新建笔记走界面按钮

            // 内容保护状态先托管：setup 下发的初始防护与前端挂载后的偏好设置
            // 共用同一份 applied/desired 记录（幂等下发 + 挂起补发）
            app.manage(ContentProtection(Mutex::new(ContentProtectionState::default())));

            // 桌面快捷方式中文名（Windows，见 desktop_shortcut.rs）：
            // NSIS 模板用 productName 建快捷方式不随系统语言，中文系统首启改名
            #[cfg(target_os = "windows")]
            desktop_shortcut::maybe_rename_desktop_shortcut(app.handle());

            // 禁用 webview 右键菜单：三重防御
            //   1. Rust eval 注入 document 级 contextmenu preventDefault（此处，SPA 永久生效）
            //   2. 前端 web/src/main.tsx 的 window 级 capture 监听
            //   3. 前端 web/src/main.tsx 的 document 级 capture 监听
            // 但在可编辑元素中保留右键菜单（剪切/复制/粘贴/全选），
            // 否则用户无法在输入框/文本域中使用右键编辑功能。
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.eval(
                    "document.addEventListener('contextmenu', e => {\
                        const t = e.target;\
                        if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;\
                        e.preventDefault();\
                    });"
                );
                // 防截屏：窗口内容设为 content_protected 后，系统截图、录屏、Recent Apps 预览将得到黑屏
                // macOS: NSWindow.sharingType = NSWindowSharingNone
                // Windows: SetWindowDisplayAffinity(WDA_MONITOR)
                // Linux: 取决于窗口管理器支持
                // Tauri 2.11 方法名为 set_content_protected（早期文档/示例误写 set_protected）
                // 失败时仅日志告警，不阻塞启动（部分 Linux WM 不支持）
                match w.set_content_protected(true) {
                    Ok(()) => {
                        if let Ok(mut s) = app.state::<ContentProtection>().0.lock() {
                            s.applied = Some(true);
                        }
                    }
                    Err(e) => eprintln!("[DustNote] 防截屏 set_content_protected 失败: {e}"),
                }
            }

            // 系统托盘
            // 托盘菜单默认中文(web 挂载后按当前语言经 set_tray_menu_lang 校正)
            let quit_i = MenuItem::with_id(app, "quit", "退出尘渊笔记", true, None::<&str>)?;
            let show_i = MenuItem::with_id(app, "show", "显示尘渊笔记", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            // 系统托盘：default_window_icon 在极少数情况下可能为 None
            //（如配置缺失或资源加载失败），用 unwrap() 会导致启动 panic。
            // 若图标存在则设置到托盘，否则仅打印警告，托盘仍可使用（显示系统默认图标）。
            let mut tray_builder = TrayIconBuilder::with_id("main")
                .tooltip("DustNote")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => {
                        app.exit(0);
                    }
                    "show" => restore_main_window(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        restore_main_window(app);
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            } else {
                eprintln!("[DustNote] 警告：default_window_icon 为空，托盘将使用系统默认图标");
            }

            let tray = tray_builder.build(app)?;
            app.manage(TrayState(Mutex::new(Some(tray))));

            // 全局快捷键：Ctrl+Shift+M 唤起主窗口（仅桌面平台生效）
            // 若快捷键被其他程序占用，仅打印警告，不阻止启动
            #[cfg(desktop)]
            {
                let shortcut_result: Result<(), tauri_plugin_global_shortcut::Error> = (|| {
                    let builder = tauri_plugin_global_shortcut::Builder::new()
                        .with_shortcuts(["CommandOrControl+Shift+M"])?
                        .with_handler(|app, _shortcut, event| {
                            if event.state == ShortcutState::Pressed {
                                restore_main_window(app);
                            }
                        });
                    app.handle().plugin(builder.build())?;
                    Ok(())
                })();
                if let Err(e) = shortcut_result {
                    eprintln!("[DustNote] 全局快捷键注册失败（可能被其他程序占用）: {e}");
                }
            }

            // 静默启动
            let args: Vec<String> = std::env::args().collect();
            if args.contains(&"--silent".to_string()) {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭按钮最小化到托盘
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "file_new_note" => {
                let _ = app.emit("menu://action", "file_new_note");
            }
            "file_quit" => {
                app.exit(0);
            }
            "view_zoom_in" => {
                let _ = app.emit("menu://action", "view_zoom_in");
            }
            "view_zoom_out" => {
                let _ = app.emit("menu://action", "view_zoom_out");
            }
            "view_zoom_reset" => {
                let _ = app.emit("menu://action", "view_zoom_reset");
            }
            "view_toggle_fullscreen" => {
                if let Some(w) = app.get_webview_window("main") {
                    let is_fs = w.is_fullscreen().unwrap_or(false);
                    let _ = w.set_fullscreen(!is_fs);
                }
            }
            "view_toggle_sidebar" => {
                let _ = app.emit("menu://action", "view_toggle_sidebar");
            }
            "help_about" => {
                let _ = app.emit("menu://action", "help_about");
            }
            "help_check_update" => {
                let _ = app.emit("menu://action", "help_check_update");
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            show_main_window,
            save_file_dialog,
            set_tray_tooltip,
            set_content_protected,
            set_tray_menu_lang,
            app_version,
            app_arch,
            download_and_run_installer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
