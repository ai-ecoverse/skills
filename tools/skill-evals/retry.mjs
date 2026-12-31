export const transientJudgeError = (error) =>
  /HTTP (429|5\d\d)|throttl|timed? ?out|ECONNRESET|fetch failed|socket hang up/i.test(
    error.message
  );

export async function withRetry(
  work,
  {
    delays = [15_000, 45_000],
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    isTransient = transientJudgeError,
  } = {}
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= delays.length || !isTransient(error)) throw error;
      await sleep(delays[attempt]);
    }
  }
}
