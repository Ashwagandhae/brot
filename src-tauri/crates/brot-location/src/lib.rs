//! Turning coordinates into short place names: user-defined named
//! places, and reverse-geocoded names deduplicated against the
//! device's current location.

use std::sync::OnceLock;

use reverse_geocoder::ReverseGeocoder;

/// a user-defined place (from a note tagged @location) that labels
/// coordinates within `radius` meters of it
#[derive(Debug, Clone)]
pub struct NamedLocation {
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    pub radius: f64,
}

fn geocoder() -> &'static ReverseGeocoder {
    static GEOCODER: OnceLock<ReverseGeocoder> = OnceLock::new();
    GEOCODER.get_or_init(ReverseGeocoder::new)
}

/// meters between two coordinates (haversine)
fn distance_m(a: (f64, f64), b: (f64, f64)) -> f64 {
    const EARTH_RADIUS_M: f64 = 6_371_000.0;
    let (lat1, lon1) = (a.0.to_radians(), a.1.to_radians());
    let (lat2, lon2) = (b.0.to_radians(), b.1.to_radians());
    let dlat = lat2 - lat1;
    let dlon = lon2 - lon1;
    let h = (dlat / 2.0).sin().powi(2) + lat1.cos() * lat2.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_M * h.sqrt().asin()
}

/// city, region and country of a coordinate, most specific first
fn place_parts(coords: (f64, f64)) -> Vec<String> {
    let record = &geocoder().search(coords).record;
    [&record.name, &record.admin1, &record.cc]
        .into_iter()
        .filter(|part| !part.is_empty())
        .cloned()
        .collect()
}

pub fn location_name(
    coords: (f64, f64),
    current: Option<(f64, f64)>,
    locations: &[NamedLocation],
) -> String {
    let nearest = locations
        .iter()
        .map(|location| (distance_m(coords, (location.lat, location.lon)), location))
        .filter(|(distance, location)| *distance <= location.radius)
        .min_by(|a, b| a.0.total_cmp(&b.0));
    if let Some((_, location)) = nearest {
        return location.name.clone();
    }

    let parts = place_parts(coords);
    let current_parts = current.map(place_parts).unwrap_or_default();
    let kept: Vec<&str> = parts
        .iter()
        .zip(
            current_parts
                .iter()
                .map(Some)
                .chain(std::iter::repeat(None)),
        )
        .filter(|(part, current_part)| Some(*part) != *current_part)
        .map(|(part, _)| part.as_str())
        .collect();
    if kept.is_empty() {
        parts.first().cloned().unwrap_or_default()
    } else {
        kept.join(", ")
    }
}
