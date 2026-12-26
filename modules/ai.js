// Board Tab — AI Module
// Uses the model built into Chrome. It runs on this computer: no key, and nothing is sent out.
// Titles and page text are other people's words, so answers are only ever numbers, short tags or plain note text.

import { parseTags } from './search.js';

export const AI_LANGUAGES = ['en', 'es', 'ja', 'de', 'fr'];
export const AI_UNAVAILABLE = "Chrome's built-in AI can't run on this computer. It needs an up-to-date Chrome, 22 GB of free disk space, and 16 GB of memory or a graphics card with more than 4 GB.";
export const AI_DOWNLOAD = 'The first time, Chrome has to download its AI model (a few GB). Keep this window open until it is done.';

const LINKS_AT_ONCE = 20;
const MAX_TAGS = 3;
const MAX_TAG_LENGTH = 24;

const _textIn = (language) => ({
  expectedInputs: [{ type: 'text', languages: [language] }],
  expectedOutputs: [{ type: 'text', languages: [language] }]
});

/** @returns {Promise<'unavailable'|'downloadable'|'downloading'|'available'>} */
export async function aiState(language = 'en') {
  return 'LanguageModel' in self ? LanguageModel.availability(_textIn(language)) : 'unavailable';
}

// Chrome only starts a download right after a click, so call this from a click
async function _createSession(instructions, language, { signal, progress }) {
  const needsDownload = await aiState(language) !== 'available';
  return LanguageModel.create({
    ..._textIn(language),
    initialPrompts: [{ role: 'system', content: instructions }],
    signal,
    monitor: (m) => m.addEventListener('downloadprogress', (e) => {
      if (needsDownload) progress(`Downloading Chrome's AI model… ${Math.round(e.loaded * 100)}%`);
    })
  });
}

const _short = (text) => text.replace(/\s+/g, ' ').slice(0, 80);

function _describe({ title, url }) {
  const { hostname, pathname } = new URL(url);
  return `${_short(title || url)} (${_short(hostname + pathname)})`;
}

/**
 * Ask about each text in its own copy of the session, so one does not influence the next.
 * @returns {Promise<any[]>} the parsed answers, null for one that failed. Throws only when all of them fail.
 */
async function _askEach(instructions, texts, responseConstraint, what, run) {
  const session = await _createSession(instructions, 'en', run);
  try {
    const answers = [];
    let failed = 0;
    for (const text of texts) {
      run.progress(`Reading ${what} ${answers.length + 1} of ${texts.length}…`);
      const chat = await session.clone({ signal: run.signal });
      try {
        answers.push(JSON.parse(await chat.prompt(text, { signal: run.signal, responseConstraint })));
      } catch (err) {
        if (run.signal.aborted || ++failed === texts.length) throw err;
        answers.push(null);
      } finally {
        chat.destroy();
      }
    }
    return answers;
  } finally {
    session.destroy();
  }
}

/**
 * Pick the best board for each link.
 * @param {{ title: string, url: string }[]} links
 * @param {{ title: string, examples: string[] }[]} boards
 * @param {{ signal: AbortSignal, progress: (text: string) => void }} run
 * @returns {Promise<number[]>} per link, the index of its board, or -1 to leave it
 */
export async function suggestBoards(links, boards, run) {
  // shortcut: about 50 boards fit in the model's memory, split the list if someone has more
  const answers = await _askEach([
    'You sort web links into boards. The boards are:',
    ...boards.map((b, i) => `${i + 1}. ${_short(b.title)} (has: ${b.examples.map(_short).join(', ') || 'nothing yet'})`),
    'For each link, answer with the number of the one board it clearly belongs to, or 0 if none fits well.'
  ].join('\n'), links.map(_describe), { type: 'integer', minimum: 0, maximum: boards.length }, 'link', run);
  return answers.map(number => boards[number - 1] ? number - 1 : -1);
}

/**
 * What someone wants, in their own words.
 * @returns {Promise<{ action: 'find'|'move'|'other', board: number }>} board: the index of the board to move to, or -1
 */
export async function readRequest(question, boardTitles, run) {
  const session = await _createSession([
    'A person asks for something to be done with their saved web links. Their boards are:',
    ...boardTitles.map((title, i) => `${i + 1}. ${_short(title)}`),
    'Say which action they want: "find" to look for or open links, "move" to put links on a board, "other" for anything else.',
    'For "move", also give the number of the board the links should go to. Use 0 if they name no board from the list.'
  ].join('\n'), 'en', run);
  try {
    const { action, board } = JSON.parse(await session.prompt(question, {
      signal: run.signal,
      responseConstraint: {
        type: 'object', required: ['action', 'board'], additionalProperties: false,
        properties: { action: { enum: ['find', 'move', 'other'] }, board: { type: 'integer', minimum: 0, maximum: boardTitles.length } }
      }
    }));
    return { action, board: boardTitles[board - 1] === undefined ? -1 : board - 1 };
  } finally {
    session.destroy();
  }
}

/** The links a request is about, in their order. */
export async function pickLinks(question, links, run) {
  const batches = [];
  for (let i = 0; i < links.length; i += LINKS_AT_ONCE) batches.push(links.slice(i, i + LINKS_AT_ONCE));
  const answers = await _askEach([
    `A person asked this about their saved web links: "${question}"`,
    'Each message is a numbered list of links. Answer with the numbers of the links the person means. If there are none, answer with an empty list.'
  ].join('\n'),
  batches.map(batch => batch.map((link, i) => `${i + 1}. ${_describe(link)}`).join('\n')),
  { type: 'array', items: { type: 'integer', minimum: 1, maximum: LINKS_AT_ONCE }, maxItems: LINKS_AT_ONCE },
  'your links, part', run);
  return batches.flatMap((batch, i) => batch.filter((_, j) => [answers[i]].flat().includes(j + 1)));
}

/** Up to three tags for each link, or none. */
export async function suggestTags(links, tagsInUse, run) {
  const answers = await _askEach([
    `You choose tags for saved web links. A tag is one short, common word for the subject. Give each link 1 to ${MAX_TAGS} tags, or none if the subject is unclear.`,
    ...(tagsInUse.length ? [`Use these tags when they fit: ${tagsInUse.map(_short).join(', ')}`] : [])
  ].join('\n'), links.map(_describe), { type: 'array', items: { type: 'string', maxLength: MAX_TAG_LENGTH }, maxItems: MAX_TAGS }, 'link', run);
  return answers.map(answer => parseTags([answer].flat()
    .filter(tag => typeof tag === 'string' && tag.length <= MAX_TAG_LENGTH)
    .map(tag => tag.trim().replace(/\s+/g, '-')).join(' ')).slice(0, MAX_TAGS));
}

/** One or two sentences about a page, in the page's language. */
export async function summarizePage({ title, text, language }, run) {
  const session = await _createSession(
    'You write a short note that helps a person remember what a saved web page is about. Write one or two plain sentences in the language of the page. No lists, no headings, no introduction.',
    language, run
  );
  try {
    run.progress('Reading the page…');
    return (await session.prompt(`Title: ${_short(title)}\n\nPage text:\n${text}`, { signal: run.signal })).trim();
  } finally {
    session.destroy();
  }
}
