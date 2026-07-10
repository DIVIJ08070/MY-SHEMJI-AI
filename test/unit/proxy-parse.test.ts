import { describe, it, expect } from 'vitest';
import {
  extractCliJson,
  parseModelReply,
  parseStreamLine,
  makeReplyStreamFilter,
} from '../../proxy/parse';

// T3 proxy parse unit tests (SPEC section 6.6, 6.7, section 13): extract the CLI JSON envelope,
// pull reply + verdict, and DROP anything off-contract (unknown verdict -> unsure; chat never
// carries a verdict; prose falls back to the reply text).

describe('extractCliJson', () => {
  it('pulls the result text from a success envelope', () => {
    expect(
      extractCliJson('{"type":"result","subtype":"success","is_error":false,"result":"Hello"}'),
    ).toBe('Hello');
  });

  it('throws on an error envelope or garbage', () => {
    expect(() =>
      extractCliJson('{"type":"result","subtype":"error","is_error":true,"result":"x"}'),
    ).toThrow();
    expect(() => extractCliJson('not json')).toThrow();
  });
});

describe('parseModelReply', () => {
  it('extracts reply text and a valid verdict for analyze', () => {
    const r = parseModelReply('This chart shows growth. @@VERDICT:throw@@', { analyze: true });
    expect(r.reply).toBe('This chart shows growth.');
    expect(r.verdict).toBe('throw');
  });

  it('drops an off-contract verdict to unsure for analyze', () => {
    const r = parseModelReply('Some text @@VERDICT:delete@@', { analyze: true });
    expect(r.verdict).toBe('unsure');
    expect(r.reply).not.toContain('@@VERDICT');
    expect(r.reply).toBe('Some text');
  });

  it('defaults to unsure when analyze prose has no verdict', () => {
    const r = parseModelReply('Just prose, no marker.', { analyze: true });
    expect(r.verdict).toBe('unsure');
    expect(r.reply).toBe('Just prose, no marker.');
  });

  it('never returns a verdict for chat and strips a stray marker', () => {
    const r = parseModelReply('hi there @@VERDICT:keep@@', { analyze: false });
    expect(r.verdict).toBeNull();
    expect(r.reply).toBe('hi there');
  });

  it('accepts a JSON object reply and validates the verdict', () => {
    expect(parseModelReply('{"reply":"J","verdict":"keep"}', { analyze: true })).toEqual({
      reply: 'J',
      verdict: 'keep',
    });
    // off-contract verdict inside the JSON object is dropped to unsure
    expect(parseModelReply('{"reply":"J","verdict":"delete"}', { analyze: true }).verdict).toBe(
      'unsure',
    );
  });
});

describe('parseStreamLine', () => {
  it('reads text_delta partials and the terminal result, ignores noise', () => {
    expect(
      parseStreamLine(
        '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}',
      ),
    ).toEqual({ kind: 'delta', text: 'Hi' });
    expect(parseStreamLine('{"type":"result","subtype":"success","result":"done"}')).toEqual({
      kind: 'result',
      text: 'done',
    });
    expect(parseStreamLine('not json')).toBeNull();
  });
});

describe('makeReplyStreamFilter', () => {
  it('suppresses the trailing verdict marker from streamed text', () => {
    const f = makeReplyStreamFilter();
    let out = '';
    out += f.feed('Nice chart. ');
    out += f.feed('@@VERDICT:keep@@');
    out += f.flush();
    expect(out).toBe('Nice chart. ');
  });

  it('handles a marker split across chunks', () => {
    const f = makeReplyStreamFilter();
    let out = '';
    out += f.feed('done @@VER');
    out += f.feed('DICT:throw@@');
    out += f.flush();
    expect(out).toBe('done ');
  });
});
