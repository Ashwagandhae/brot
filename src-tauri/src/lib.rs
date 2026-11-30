use message::{ClientMessage, handle_message_and_errors};
use missed_events::set_event_ready;
use state::AppState;
use tauri::{Manager, State};

#[cfg(not(target_os = "android"))]
use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};

#[cfg(not(target_os = "android"))]
use window::{complete_search, open_search, open_window};

#[cfg(not(target_os = "android"))]
use window_state::update_window_state;

use crate::message::ServerResult;

pub mod clipboard;
pub mod extract_typst;
pub mod device_location;
pub mod git_sync;
pub mod message;
pub mod missed_events;
pub mod previewer;
pub mod server;
pub mod state;
pub mod window_state;

#[cfg(not(target_os = "android"))]
pub mod window;

#[tauri::command]
async fn message_command(
    message: ClientMessage,
    state: State<'_, AppState>,
) -> Result<ServerResult, String> {
    Ok(handle_message_and_errors(message, &state).await)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let builder = builder.plugin(tauri_plugin_geolocation::init());
    let app = builder
        .setup(|app| {
            let state = AppState::new(app).expect("failed to init app state");
            app.manage(state);
            let app_handle = app.handle().clone();
            // app.set_activation_policy(ActivationPolicy::Accessory);
            device_location::init(&app_handle);
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let app_handle = app_handle.clone();
                std::thread::spawn(move || {
                    let sys = actix_rt::System::new();
                    sys.block_on(async {
                        if let Err(e) = server::run_server(app_handle).await {
                            eprintln!("Actix server failed: {:?}", e);
                        }
                    });
                });
            }

            {
                let state: State<'_, AppState> = app_handle.state();
                state.git.spawn_worker();
            }
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                let state: State<'_, AppState> = app_handle.state();
                state
                    .file_manager
                    .reload_files()
                    .await
                    .expect("failed initial file sync");
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            message_command,
            set_event_ready,
            #[cfg(not(target_os = "android"))]
            open_window,
            #[cfg(not(target_os = "android"))]
            update_window_state,
            #[cfg(not(target_os = "android"))]
            complete_search,
        ]);

    let app = {
        #[cfg(not(target_os = "android"))]
        {
            app.plugin(tauri_plugin_shell::init()).plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_shortcuts([
                        "command+semicolon",
                        "command+quote",
                        "command+shift+semicolon",
                        "command+control+alt+shift+semicolon",
                        "command+control+alt+shift+quote",
                    ])
                    .expect("failed to set shortcuts")
                    .with_handler(|app, shortcut, event| {
                        let state = app.state::<AppState>();
                        if event.state == ShortcutState::Pressed {
                            if shortcut.matches(Modifiers::SUPER, Code::Semicolon)
                                || shortcut.matches(
                                    Modifiers::SUPER
                                        | Modifiers::CONTROL
                                        | Modifiers::ALT
                                        | Modifiers::SHIFT,
                                    Code::Semicolon,
                                )
                            {
                                use crate::window::toggle_pinned;
                                toggle_pinned(app.clone(), state.clone());
                            } else if shortcut.matches(Modifiers::SUPER, Code::Quote)
                                || shortcut.matches(
                                    Modifiers::SUPER
                                        | Modifiers::CONTROL
                                        | Modifiers::ALT
                                        | Modifiers::SHIFT,
                                    Code::Quote,
                                )
                            {
                                open_search(app.clone(), state.clone());
                            } else if shortcut
                                .matches(Modifiers::SUPER | Modifiers::SHIFT, Code::Semicolon)
                            {
                                use crate::message::locater::Locater;
                                open_window(app.clone(), state.clone(), Locater::New);
                            }
                        }
                    })
                    .build(),
            )
        }
        #[cfg(target_os = "android")]
        {
            app
        }
    };
    #[cfg(not(target_os = "android"))]
    app.build(tauri::generate_context!())
        .expect("error building app")
        .run(|_app_handle, event| match event {
            tauri::RunEvent::ExitRequested { api, .. } => {
                api.prevent_exit();
            }
            _ => {}
        });
    #[cfg(target_os = "android")]
    app.run(tauri::generate_context!())
        .expect("err while running");
}
