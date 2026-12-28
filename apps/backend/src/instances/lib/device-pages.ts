const ENTITIES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const shown = (text: string): string => text.replace(/[&<>"']/g, (char) => ENTITIES[char]!);

const STYLE = 'body{font-family:system-ui;max-width:26rem;margin:4rem auto;padding:0 1.5rem;line-height:1.5}'
  + 'h1{font-size:1.4rem}code{display:block;font-size:1.8rem;letter-spacing:.1em;margin:1rem 0}'
  + 'input[type=text]{font:inherit;font-size:1.4rem;width:100%;box-sizing:border-box;padding:.5rem;margin:.5rem 0 1rem;text-transform:uppercase}'
  + 'button{font:inherit;padding:.6rem 1.2rem;margin-right:.75rem;cursor:pointer}';

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><h1>${title}</h1>${body}</body></html>`;

const WRONG_CODE: Readonly<Record<string, string>> = {
  NotFoundError: 'No sign-in is waiting for that code. Check it against the one in your terminal.',
  NoCodeError: 'Enter the code your terminal shows.',
  ExpiredError: 'That code ran out. Run the sign-in in your terminal again for a new one.',
  AlreadyUsedError: 'That code was used already. Run the sign-in in your terminal again for a new one.',
};

export interface DeviceCodePage {
  status?: number | undefined;
  html: string;
}

export function deviceCodePage(form: string, problem: { name: string } | undefined): DeviceCodePage {
  if (problem?.name === 'AbortedError') return { status: 200, html: page('Nothing was signed in', '<p>You refused it, so your terminal was told no. You can close this page.</p>') };
  const wrong = problem ? WRONG_CODE[problem.name] : undefined;
  const said = problem ? wrong ?? 'That sign-in could not be finished. Run it in your terminal again.' : 'Enter the code your terminal shows.';
  return {
    status: problem && !wrong ? undefined : wrong ? 400 : 200,
    html: page('Sign in to Koala from a terminal', `<p>${said}</p>${form.replace(/ onfocus="[^"]*"/, '')}<button type="submit" form="op.deviceInputForm">Continue</button>`),
  };
}

export interface DeviceAsking {
  asking: string;
  code: string;
  from: string | undefined;
}

export const deviceConfirmPage = (form: string, { asking, code, from }: DeviceAsking): string =>
  page(`Sign in ${shown(asking)}?`, `<p>${shown(asking)} on another computer is asking to be signed in as you. It will reach your Koala, your projects and your machines until you sign it out.</p>`
    + `<p>Its terminal shows this code:</p><code>${shown(code)}</code>`
    + `<p>${from ? `It was asked from the address ${shown(from)}.` : 'Root could not tell where it was asked from.'}</p>`
    + '<p>If you did not start this yourself, refuse it.</p>'
    + `${form}<button type="submit" form="op.deviceConfirmForm">Sign it in</button><button type="submit" form="op.deviceConfirmForm" name="abort" value="yes">Refuse</button>`);

export interface ProgramAsking {
  asking: string;
  email: string;
  action: string;
}

export const programApprovalPage = ({ asking, email, action }: ProgramAsking): string =>
  page(`Sign in ${shown(asking)}?`, `<p>A program on this computer, ${shown(asking)}, is asking to be signed in as you, ${shown(email)}. It will reach your Koala, your projects and your machines until you sign it out.</p>`
    + '<p>If you did not just run koala login in a terminal on this computer, refuse it.</p>'
    + `<form method="post" action="${shown(action)}"><button type="submit" name="answer" value="allow">Sign it in</button><button type="submit" name="answer" value="refuse">Refuse</button></form>`);

export const deviceDonePage =(asking: string): string =>
  page('Signed in', `<p>${shown(asking)} is signed in as you. Go back to your terminal; you can close this page.</p>`);
