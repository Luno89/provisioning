export const HIDDEN = '<hidden>';

const SECRET_NAME = '(?:[A-Za-z0-9_.-]*(?:token|secret|password|passwd|signature|credential|api_?key)[A-Za-z0-9_.-]*|code|state|nonce|ticket|key|sig|session_state)';
const PARAM = new RegExp(`([?&#;]|%3F|%26|%23)(${SECRET_NAME})(=|%3D)[^&#;\\s"'<>)\\]]+`, 'gi');
const USER_INFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@?#]+@/gi;
const INTERACTION = /(interaction(?:\/|%2F))[A-Za-z0-9_-]{8,}/gi;
const SIGNED_TOKEN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g;

export const urlsHidden = (text: string): string => text
  .replace(USER_INFO, `$1${HIDDEN}@`)
  .replace(PARAM, `$1$2$3${HIDDEN}`)
  .replace(INTERACTION, `$1${HIDDEN}`)
  .replace(SIGNED_TOKEN, HIDDEN);

export const shownUrl = (url: string): string => urlsHidden(url);
