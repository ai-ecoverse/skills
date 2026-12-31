export async function synthesizeVoicePreview(xai, { text, voiceId, language = 'en' } = {}) {
  if (!text?.trim()) throw new Error('No preview text given');
  if (!voiceId) throw new Error('No voice selected');
  const bytes = await xai({
    method: 'POST',
    path: '/tts',
    body: { text, voice_id: voiceId, language },
    binary: true,
  });
  if (bytes.length < 2 || bytes[0] !== 0xff || (bytes[1] & 0xe0) !== 0xe0)
    throw new Error(`xAI sent ${bytes.length} bytes that are not an MP3`);
  return bytes;
}
