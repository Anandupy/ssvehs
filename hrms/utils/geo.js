const EARTH_RADIUS_METERS = 6371000;

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Computes great-circle distance between two WGS-84 coordinates using the Haversine formula.
 */
function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Validates submitted coordinates, checks for suspicious/mocked signals,
 * and evaluates geofence + GPS accuracy thresholds on the backend.
 */
function evaluateGeofence({
  lat,
  lng,
  accuracy,
  clientTimestamp,
  settings,
  isSimulated = false
}) {
  const schoolLat = Number(settings.school_lat);
  const schoolLng = Number(settings.school_lng);
  const radiusM = Number(settings.geofence_radius_m || 20);
  const maxAccuracyM = Number(settings.max_gps_accuracy_m || 50);

  const numLat = Number(lat);
  const numLng = Number(lng);
  const numAcc = Number(accuracy);

  if (
    !Number.isFinite(numLat) || !Number.isFinite(numLng) ||
    numLat < -90 || numLat > 90 || numLng < -180 || numLng > 180 ||
    (numLat === 0 && numLng === 0)
  ) {
    return {
      allowed: false,
      status: 'FLAGGED_SUSPICIOUS',
      distanceMeters: null,
      accuracyMeters: Number.isFinite(numAcc) ? numAcc : null,
      suspiciousFlags: ['INVALID_COORDINATES'],
      message: 'Invalid GPS coordinates submitted. Please enable location services and try again.'
    };
  }

  if (!Number.isFinite(numAcc) || numAcc < 0) {
    return {
      allowed: false,
      status: 'POOR_ACCURACY',
      distanceMeters: null,
      accuracyMeters: null,
      suspiciousFlags: ['MISSING_ACCURACY'],
      message: 'Unable to verify your precise location. Please try again from an area with a stronger GPS signal.'
    };
  }

  const suspiciousFlags = [];

  if (isSimulated) {
    suspiciousFlags.push('SIMULATED_COORDINATES');
  }

  // Flag suspiciously exact 0m accuracy (browsers rarely report 0 unless mocked)
  if (numAcc === 0 && !isSimulated) {
    suspiciousFlags.push('ZERO_ACCURACY_ANOMALY');
  }

  // Check stale or future-dated client timestamp (> 5 mins skew)
  if (clientTimestamp) {
    const parsedTs = Date.parse(clientTimestamp);
    if (Number.isNaN(parsedTs)) {
      suspiciousFlags.push('INVALID_TIMESTAMP');
    } else {
      const skewMs = Math.abs(Date.now() - parsedTs);
      if (skewMs > 5 * 60 * 1000) {
        suspiciousFlags.push('STALE_OR_SKEWED_TIMESTAMP');
      }
    }
  }

  const distanceMeters = Math.round(haversineDistanceMeters(numLat, numLng, schoolLat, schoolLng) * 100) / 100;

  if (numAcc > maxAccuracyM) {
    return {
      allowed: false,
      status: 'POOR_ACCURACY',
      distanceMeters,
      accuracyMeters: numAcc,
      suspiciousFlags,
      message: 'Unable to verify your precise location. Please try again from an area with a stronger GPS signal.'
    };
  }

  if (distanceMeters > radiusM) {
    return {
      allowed: false,
      status: 'OUTSIDE_RADIUS',
      distanceMeters,
      accuracyMeters: numAcc,
      suspiciousFlags,
      message: "You are outside the school's permitted attendance area. Please reach the school premises to mark your attendance."
    };
  }

  return {
    allowed: true,
    status: suspiciousFlags.length > 0 && !isSimulated ? 'FLAGGED_SUSPICIOUS' : 'VERIFIED',
    distanceMeters,
    accuracyMeters: numAcc,
    suspiciousFlags,
    message: 'Location verified within school geofence.'
  };
}

module.exports = {
  haversineDistanceMeters,
  evaluateGeofence
};
