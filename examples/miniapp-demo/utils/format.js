function formatDistance(meters) {
  if (!Number.isFinite(meters)) return ''
  if (meters < 1000) return Math.round(meters) + ' m'
  return (meters / 1000).toFixed(1) + ' km'
}

module.exports = { formatDistance }
