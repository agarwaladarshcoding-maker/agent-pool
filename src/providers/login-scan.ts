import { stripAnsi } from '../strip-ansi';
import type { SignInFlow } from '../protocol';

const URL_RE = /https?:\/\/[^\s"'<>`\u0007\u001b]+/g;
const DEVICE_CODE_RE = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/;
const PASTE_RE = /paste[^\n]{0,40}code|enter[^\n]{0,20}(authorization|verification) code/i;

/** Finds the sign-in link, device code and paste prompt in a CLI's login output. */
export function scanLoginOutput(raw: string): Pick<SignInFlow, 'url' | 'userCode' | 'needsCode'> {
  const out = stripAnsi(raw);
  const urls = (out.match(URL_RE) ?? [])
    .map((u) => u.replace(/[).,;:\]]+$/, ''))
    .filter((u) => !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(u));
  const url = urls[urls.length - 1];
  let userCode = out.match(DEVICE_CODE_RE)?.[1];
  if (!userCode && url) {
    const fromUrl = url.match(/[?&](?:user_code|code)=([A-Z0-9]{4}-[A-Z0-9]{4})\b/);
    userCode = fromUrl?.[1];
  }
  return { url, userCode, needsCode: PASTE_RE.test(out) };
}
