// Board Tab — AI Module
// Uses the model built into Chrome. It runs on this computer: no key, and nothing is sent out.
// Titles and page text are other people's words, so answers are only ever a board number or plain note text.

export const AI_LANGUAGES = ['en', 'es', 'ja', 'de', 'fr'];
export const AI_UNAVAILABLE = "Chrome's built-in AI can't run on this computer. It needs an up-to-date Chrome, 22 GB of free disk space, and 16 GB of memory or a graphics card with more than 4 GB.";
export const AI_DOWNLOAD = 'The first time, Chrome has to download its AI model (a few GB). Keep this window open until it is done.';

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

/**
 * Pick the best board for each link.
 * @param {{ title: string, url: string }[]} links
 * @param {{ title: string, examples: string[] }[]} boards
 * @param {{ signal: AbortSignal, progress: (text: string) => void }} run
 * @returns {Promise<number[]>} per link, the index of its board, or -1 to leave it
 */
export async function suggestBoards(links, boards, run) {
  // shortcut: about 50 boards fit in the model's memory, split the list if someone has more
  const session = await _createSession([
    'You sort web links into boards. The boards are:',
    ...boards.map((b, i) => `${i + 1}. ${_short(b.title)} (has: ${b.examples.map(_short).join(', ') || 'nothing yet'})`),
    'For each link, answer with the number of the one board it clearly belongs to, or 0 if none fits well.'
  ].join('\n'), 'en', run);

  try {
    const picks = [];
    let failed = 0;
    for (const link of links) {
      run.progress(`Reading link ${picks.length + 1} of ${links.length}…`);
      const { hostname, pathname } = new URL(link.url);
      const chat = await session.clone({ signal: run.signal }); // so one link does not influence the next
      try {
        const answer = await chat.prompt(`Title: ${_short(link.title)}\nAddress: ${_short(hostname + pathname)}`, {
          signal: run.signal,
          responseConstraint: { type: 'integer', minimum: 0, maximum: boards.length }
        });
        const number = parseInt(answer, 10);
        picks.push(number >= 1 && number <= boards.length ? number - 1 : -1);
      } catch (err) {
        if (run.signal.aborted || ++failed === links.length) throw err;
        picks.push(-1); // one bad answer: leave that link where it is
      } finally {
        chat.destroy();
      }
    }
    return picks;
  } finally {
    session.destroy();
  }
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
