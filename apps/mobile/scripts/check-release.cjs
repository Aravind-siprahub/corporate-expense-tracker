function validateReleaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Set EXPO_PUBLIC_API_URL to the HTTPS address of the production API.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || value !== value.trim() || value.endsWith('/')) {
    throw new Error('EXPO_PUBLIC_API_URL must use HTTPS and contain no credentials, query, fragment or trailing slash.');
  }
}

if (require.main === module && process.env.EAS_BUILD_PROFILE === 'production') {
  validateReleaseUrl(process.env.EXPO_PUBLIC_API_URL);
}

module.exports = { validateReleaseUrl };
