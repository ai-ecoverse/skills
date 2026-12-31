export async function mintEphemeralToken(xai, ttlSeconds = 300) {
  const seconds = Math.max(10, Math.round(ttlSeconds));
  const secret = await xai({
    method: 'POST',
    path: '/realtime/client_secrets',
    body: { expires_after: { seconds } },
  });
  if (!secret?.value) throw new Error('xAI returned no session key');
  return secret;
}

export async function fetchVoices(xai) {
  try {
    return (await xai({ method: 'GET', path: '/tts/voices' })).voices || null;
  } catch {
    return null;
  }
}
