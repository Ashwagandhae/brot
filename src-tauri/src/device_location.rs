//! The device's current position, asked for on demand: CoreLocation
//! on macOS, the geolocation plugin on mobile, nothing elsewhere.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use ts_rs::TS;

#[derive(Serialize, Deserialize, Clone, Copy, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct GeoPosition {
    pub lat: f64,
    pub lon: f64,
}

/// the current position, or None when unavailable or not permitted
pub async fn current_location(handle: &AppHandle) -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    {
        macos::current(handle).await
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        mobile::current(handle).await
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "android",
        target_os = "ios"
    )))]
    {
        let _ = handle;
        None
    }
}

/// warms up location services (prompting for permission if needed) so
/// a fix is already available by the time the first commit asks
pub fn init(handle: &AppHandle) {
    #[cfg(target_os = "macos")]
    macos::init(handle);
    #[cfg(not(target_os = "macos"))]
    let _ = handle;
}

#[cfg(target_os = "macos")]
mod macos {
    use std::sync::Mutex;

    use objc2::rc::Retained;
    use objc2_core_location::{CLAuthorizationStatus, CLLocationManager};
    use tauri::AppHandle;

    struct ManagerHolder(Retained<CLLocationManager>);
    // the manager is only ever created and used on the main thread;
    // the holder just lives in a static so it survives between reads
    unsafe impl Send for ManagerHolder {}

    static MANAGER: Mutex<Option<ManagerHolder>> = Mutex::new(None);

    /// must run on the main thread (CLLocationManager wants a runloop
    /// for its callbacks); returns the latest position fix, if any
    fn read_location() -> Option<(f64, f64)> {
        let mut guard = MANAGER.lock().unwrap();
        let holder = guard.get_or_insert_with(|| {
            let manager = unsafe { CLLocationManager::new() };
            unsafe { manager.requestWhenInUseAuthorization() };
            unsafe { manager.startUpdatingLocation() };
            ManagerHolder(manager)
        });
        let status = unsafe { holder.0.authorizationStatus() };
        if status == CLAuthorizationStatus::NotDetermined {
            // the prompt only appears once the app can present it, so
            // keep asking until the user decides
            unsafe { holder.0.requestWhenInUseAuthorization() };
        }
        let location = unsafe { holder.0.location() }?;
        let coordinate = unsafe { location.coordinate() };
        Some((coordinate.latitude, coordinate.longitude))
    }

    pub fn init(handle: &AppHandle) {
        let _ = handle.run_on_main_thread(|| {
            read_location();
        });
    }

    pub async fn current(handle: &AppHandle) -> Option<(f64, f64)> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        handle
            .run_on_main_thread(move || {
                let _ = tx.send(read_location());
            })
            .ok()?;
        rx.await.ok()?
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
mod mobile {
    use tauri::{AppHandle, plugin::PermissionState};
    use tauri_plugin_geolocation::{GeolocationExt, PermissionType};

    pub async fn current(handle: &AppHandle) -> Option<(f64, f64)> {
        let handle = handle.clone();
        // the plugin calls block on a round trip into the platform
        tokio::task::spawn_blocking(move || {
            let geolocation = handle.geolocation();
            let mut permissions = geolocation.check_permissions().ok()?;
            if permissions.location != PermissionState::Granted {
                permissions = geolocation
                    .request_permissions(Some(vec![PermissionType::Location]))
                    .ok()?;
            }
            if permissions.location != PermissionState::Granted {
                return None;
            }
            let position = geolocation.get_current_position(None).ok()?;
            Some((position.coords.latitude, position.coords.longitude))
        })
        .await
        .ok()?
    }
}
