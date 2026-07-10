// proxy/fake.ts
// MOMO_FAKE_CLAUDE=1 canned responses (SPEC section 6.6). Deterministic replies with no `claude`
// spawn and no login -- used by the e2e suite and by QA. visionStub analyze returns the graceful
// no-fabrication fallback + `unsure` (SPEC section 6.2).

import type { ChatRequest, AnalyzeRequest, SummarizeRequest, Verdict } from '@shared/proxy-contracts';
import type { AiRoute } from './prompts';

export interface FakeReply {
  reply: string;
  verdict: Verdict | null;
}

function oneLine(s: string, cap = 140): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, cap);
}

export function fakeChat(req: ChatRequest): FakeReply {
  const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
  const q = oneLine(lastUser?.content ?? '', 100);
  const title = oneLine(req.pageContext.title || 'this page', 60);
  const reply = q
    ? `Momo here! About "${q}" on "${title}" -- short version: it looks fine and nothing to worry about.`
    : `Momo here! You're on "${title}" -- ask me anything and I'll keep it short and sweet.`;
  return { reply, verdict: null };
}

export function fakeAnalyze(req: AnalyzeRequest): FakeReply {
  const el = req.element;
  const heading = oneLine(el.headingContext ?? '', 80);
  if (el.visionStub) {
    return {
      reply: `I can't read the data inside this ${el.kind} image, but based on its ${
        heading ? `heading "${heading}"` : 'caption'
      } it looks like a chart. I'd take a closer look before deciding.`,
      verdict: 'unsure',
    };
  }
  const snippet = oneLine(el.text ?? el.csv ?? el.altText ?? '', 90);
  return {
    reply: `This is a ${el.kind} element${heading ? ` under "${heading}"` : ''}. ${
      snippet ? `It says: "${snippet}". ` : ''
    }Looks like real content worth keeping.`,
    verdict: 'keep',
  };
}

export function fakeSummarize(req: SummarizeRequest): FakeReply {
  const title = oneLine(req.pageContext.title || 'this page', 80);
  const desc = oneLine(req.pageContext.metaDescription || req.pageContext.contentText || '', 120);
  return {
    reply: `In short: "${title}". ${desc ? `${desc}. ` : ''}That's the gist -- want me to dig into any part?`,
    verdict: null,
  };
}

export function fakeResult(
  route: AiRoute,
  body: ChatRequest | AnalyzeRequest | SummarizeRequest,
): FakeReply {
  if (route === 'chat') return fakeChat(body as ChatRequest);
  if (route === 'analyze') return fakeAnalyze(body as AnalyzeRequest);
  return fakeSummarize(body as SummarizeRequest);
}
