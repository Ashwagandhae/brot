use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use ts_rs::TS;

#[derive(Serialize, Deserialize, Clone, Copy, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct GeoPosition {
    pub lat: f64,
    pub lon: f64,
    /// meters above sea level, when the fix includes it
    pub alt: Option<f64>,
}

/// the current position, or None when unavailable or not permitted
pub async fn current_location(handle: &AppHandle) -> Option<GeoPosition> {
    #[cfg(target_os = "macos")]
    {
        macos::current(handle).await
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        mobile::current(handle).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "android", target_os = "ios")))]
    {
        let _ = handle;
        None
    }
}

/// warms up location services so a fix is ready for the first commit
pub fn init(handle: &AppHandle) {
    #[cfg(target_os = "macos")]
    macos::init();
    let _ = handle;
}

#[cfg(target_os = "macos")]
mod macos {
    use std::sync::Mutex;

    use objc2::rc::Retained;
    use objc2_core_location::{CLAuthorizationStatus, CLLocationManager};
    use tauri::AppHandle;

    use super::GeoPosition;

    /// fixes older than this are from before a move or sleep; better
    /// no location than a wrong one
    const MAX_FIX_AGE_SECONDS: f64 = 120.0;

    struct ManagerHolder(Retained<CLLocationManager>);
    // only ever touched on the main thread
    unsafe impl Send for ManagerHolder {}

    static MANAGER: Mutex<Option<ManagerHolder>> = Mutex::new(None);

    /// must run on the main thread
    fn read_location() -> Option<GeoPosition> {
        let mut guard = MANAGER.lock().unwrap();
        let holder = guard.get_or_insert_with(|| {
            let manager = unsafe { CLLocationManager::new() };
            unsafe { manager.requestWhenInUseAuthorization() };
            unsafe { manager.startUpdatingLocation() };
            ManagerHolder(manager)
        });
        let status = unsafe { holder.0.authorizationStatus() };
        if status == CLAuthorizationStatus::NotDetermined {
            // keep asking until the user decides
            unsafe { holder.0.requestWhenInUseAuthorization() };
        }
        let location = unsafe { holder.0.location() }?;
        let age = -unsafe { location.timestamp().timeIntervalSinceNow() };
        if age > MAX_FIX_AGE_SECONDS {
            // kick locationd into computing a fresh fix
            unsafe { holder.0.stopUpdatingLocation() };
            unsafe { holder.0.startUpdatingLocation() };
            return None;
        }
        let coordinate = unsafe { location.coordinate() };
        // a negative vertical accuracy means the altitude is invalid
        let alt = (unsafe { location.verticalAccuracy() } >= 0.0)
            .then(|| unsafe { location.altitude() });
        Some(GeoPosition {
            lat: coordinate.latitude,
            lon: coordinate.longitude,
            alt,
        })
    }

    pub fn init() {
        // nothing: creating the manager during tauri setup (before the
        // app finishes launching) wedges the Core Location client, so
        // it is created lazily on the first read
    }

    pub async fn current(handle: &AppHandle) -> Option<GeoPosition> {
        // a stale cache kicks off a refresh; give it a moment to land
        for attempt in 0..4 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            }
            let (tx, rx) = tokio::sync::oneshot::channel();
            if handle
                .run_on_main_thread(move || {
                    let _ = tx.send(read_location());
                })
                .is_err()
            {
                return None;
            }
            if let Ok(Some(position)) = rx.await {
                return Some(position);
            }
        }
        None
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
mod mobile {
    use tauri::{AppHandle, plugin::PermissionState};
    use tauri_plugin_geolocation::{GeolocationExt, PermissionType};

    use super::GeoPosition;

    pub async fn current(handle: &AppHandle) -> Option<GeoPosition> {
        let handle = handle.clone();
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
            Some(GeoPosition {
                lat: position.coords.latitude,
                lon: position.coords.longitude,
                alt: position.coords.altitude,
            })
        })
        .await
        .ok()?
    }
}
