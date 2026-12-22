// node test.js — the one self-check for the logic in lib.js (no framework, no Electron).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('./lib');

// claude_worktree naming rule
assert.strictEqual(lib.worktreeName(12, 'FEAT | Add login page!'), '12-add-login-page');
assert.strictEqual(lib.worktreeName(7, 'No prefix here'), '7-no-prefix-here');
const long = lib.worktreeName(274, 'CHORE | ' + 'delegate from calls and tell the owner the result '.repeat(3));
assert.ok(long.length <= 64 && !long.endsWith('-') && long.startsWith('274-delegate-from-calls'), long);

// the Issues and Pull requests lists: by number as a number, highest first (as text, #9 would come before #10)
assert.deepStrictEqual([{ number: 10 }, { number: 9 }, { number: 100 }, { number: 1 }].sort(lib.byNumber).map(i => i.number), [100, 10, 9, 1]);

// blockers: only "closed as completed" unblocks
assert.deepStrictEqual(lib.openBlockers([{ number: 1, state_reason: 'completed' }, { number: 2, state_reason: null }, { number: 3, state_reason: 'not_planned' }]), [2, 3]);

// prompt: a Jinja2 template of which only the {{ variable }} placeholder is supported
const is5 = { number: 5, title: 'Fix {{ issue_url }} & <b>', url: 'https://x/5' };
assert.strictEqual(lib.issuePrompt('Implement issue #{{issue_id}}, closes #{{ issue_id }}', is5), 'Implement issue #5, closes #5');
// a value is neither read again as template text nor escaped; a lone }} is plain text
assert.strictEqual(lib.issuePrompt('{{ issue_title }} ({{issue_url}}) }}', is5), 'Fix {{ issue_url }} & <b> (https://x/5) }}');
assert.throws(() => lib.issuePrompt('#{{ issue }}', is5), /\{\{ issue \}\}, which does not exist/);
assert.throws(() => lib.issuePrompt('#{{ issue_id | upper }}', is5), /does not exist/);   // a filter
assert.throws(() => lib.issuePrompt('{% if issue_id %}x{% endif %}', is5), /not supported/);
assert.throws(() => lib.issuePrompt('#{{ issue_id }', is5), /never closed/);
assert.strictEqual(lib.issuePrompt(lib.defaultTemplate(os.tmpdir()), is5).includes('{'), false);
// autonomy
assert.match(lib.issuePrompt('x {{ issue_id }}', is5, 'semi', 'rebase'), /^x 5\n\n.*gh pr merge --rebase/);
assert.match(lib.issuePrompt('x {{ issue_id }}', is5, 'manual'), /Do not merge/);
assert.match(lib.issuePrompt('x {{ issue_id }}', is5, 'full'), /Do not merge the pull request yourself\. When it is ready for merge, say so/);
// a session already at work is handed the same sentence as a note, and told that it replaces what was said before
assert.ok(lib.mergeNote('semi', 'rebase').includes('gh pr merge --rebase') && lib.mergeNote('manual', 'squash').endsWith('replaces what was said about merging before: Do not merge the pull request; a human will review and merge it.'));
// what a first prompt alone tells a session: only the semi-auto sentence lets it merge, with any merge method
assert.deepStrictEqual(['semi', 'manual', 'full', undefined].map(a => lib.toldToMerge(lib.issuePrompt('x {{ issue_id }}', is5, a, 'rebase'))), [true, false, false, false]);
assert.strictEqual(lib.toldToMerge(undefined), false);
// a record written before there were three: auto-merge on or off. Anything else is manual, never a merge.
assert.deepStrictEqual([{ autonomy: 'semi', autoMerge: true }, { autoMerge: true }, { autoMerge: false }, {}, { autonomy: 'everything' }].map(lib.autonomyOf), ['semi', 'full', 'manual', 'manual', 'manual']);

// what happens to a PR when the agent stops
assert.strictEqual(lib.prAction(null, true), 'none');
assert.strictEqual(lib.prAction({ state: 'OPEN', isDraft: false }, true), 'review');
assert.strictEqual(lib.prAction({ state: 'OPEN', isDraft: true }, true), 'review');    // with auto-merge a draft is the app's to make ready
assert.strictEqual(lib.prAction({ state: 'OPEN', isDraft: false }, false), 'finished');
assert.strictEqual(lib.prAction({ state: 'OPEN', isDraft: true }, false), 'none');
assert.strictEqual(lib.prAction({ state: 'MERGED' }, false), 'merged');
assert.strictEqual(lib.prAction({ state: 'MERGED' }, true), 'merged');
assert.strictEqual(lib.prAction({ state: 'CLOSED' }, true), 'none');
assert.strictEqual(lib.prFollow({ pr: { state: 'MERGED' }, prWasOpen: true, done: true }, 0), 'close');
assert.strictEqual(lib.prFollow({ pr: { state: 'MERGED' }, prWasOpen: true, exited: true }, 0), 'close');
assert.strictEqual(lib.prFollow({ pr: { state: 'MERGED' }, prWasOpen: true }, 0), null);              // mid-turn: not closed under it
assert.strictEqual(lib.prFollow({ pr: { state: 'MERGED' }, done: true }, 0), null);                   // merged before the app saw it open
assert.strictEqual(lib.prFollow({ pr: { state: 'MERGED', created: 2000 }, startedAt: 1000, done: true }, 0), 'close');   // opened and merged between two looks
assert.strictEqual(lib.prFollow({ pr: { state: 'MERGED', created: 2000 }, startedAt: 1000 }, 0), null);                  // the same, mid-turn
assert.strictEqual(lib.prFollow({ pr: { state: 'MERGED', created: 1000 }, startedAt: 2000, done: true }, 0), null);      // resumed after the merge
assert.strictEqual(lib.prFollow({ pr: { state: 'OPEN' }, done: true, prLooked: 1000 }, 61000), 'look');
assert.strictEqual(lib.prFollow({ pr: { state: 'OPEN' }, done: true, prLooked: 1000 }, 60000), null);
assert.strictEqual(lib.prFollow({ pr: { state: 'CLOSED' }, done: true }, 1e9), null);
assert.strictEqual(lib.prFollow({ done: true }, 1e9), null);

// What a session still has running when its turn ends. The entries are what Claude Code 2.1.322 sent in the
// Stop hook's background_tasks for a shell in the background, a monitor (it comes as a shell) and a subagent.
const bgShell = { id: 'bm9940r1o', type: 'shell', status: 'running', description: 'Run sleep 40 in the background', command: 'sleep 40' };
const bgMonitor = { id: 'b2at8tzg2', type: 'shell', status: 'running', description: 'Tick lines from a 3-cycle 12-second loop', command: 'for i in 1 2 3; do echo tick $i; sleep 12; done' };
const bgAgent = { id: 'a93e25b9c195d5770', type: 'subagent', status: 'running', description: 'Run sleep 30 and reply', agent_type: 'general-purpose' };
assert.strictEqual(lib.backgroundWork([]), null);                 // nothing runs: the session is done
assert.strictEqual(lib.backgroundWork(undefined), null);          // a Claude Code that sends no list
assert.deepStrictEqual(lib.backgroundWork([bgShell]), { text: '1 shell', detail: 'shell: Run sleep 40 in the background' });
assert.deepStrictEqual(lib.backgroundWork([bgShell, bgAgent, bgMonitor]), {
  text: '2 shells, 1 subagent',
  detail: 'shell: Run sleep 40 in the background\nsubagent: Run sleep 30 and reply\nshell: Tick lines from a 3-cycle 12-second loop',
});
assert.deepStrictEqual(lib.backgroundWork([{ id: 't1', type: 'shell', command: 'npm run dev' }, { id: 't2' }, null]), { text: '1 shell, 1 task', detail: 'shell: npm run dev\ntask: t2' });
assert.strictEqual(lib.backgroundWork([{ type: 'shell', description: 'x'.repeat(500) }]).detail.length, 200);

// What wakes a session is reported as a prompt too. Only the owner's own words count as theirs.
assert.strictEqual(lib.ownPrompt('Run the tests and fix what fails.'), true);
assert.strictEqual(lib.ownPrompt('<task-notification>\n<task-id>bm9940r1o</task-id>\n<status>completed</status>\n<summary>Background command "Run sleep 40 in the background" completed (exit code 0)</summary>\n</task-notification>'), false);
assert.strictEqual(lib.ownPrompt('<agent-message from="a93e25b9c195d5770">\n[Subagent hand-back] The text below is the final report of a subagent this session delegated to.'), false);
assert.strictEqual(lib.ownPrompt('<div> does not close in index.html, fix it'), true);   // the owner may start with a tag too
assert.strictEqual(lib.ownPrompt('<pasted_content id="1">\nlog lines\n</pasted_content id="1">\nwhat went wrong here?'), true);
assert.strictEqual(lib.ownPrompt(undefined), true);

// auto-merge: what the review is given, and what is made of its answer
const aDraft = { number: 12, title: 'Add --json', body: 'Closes #5', isDraft: true };
const reviewText = lib.reviewPrompt({ task: 'Implement #5', issue: { number: 5, title: 'JSON output', body: 'Wanted: --json' }, pr: aDraft, asked: ['Keep the alias.'], said: 'PR #12 is ready for merge.' });
for (const part of ['<task>\nImplement #5\n</task>', '#5 "JSON output":\n<issue>\nWanted: --json\n</issue>', '#12 "Add --json", still marked as a draft:\n<pull_request>\nCloses #5\n</pull_request>',
  '<follow_up>\nKeep the alias.\n</follow_up>', '<last_message>\nPR #12 is ready for merge.\n</last_message>', '- "merge":', '- "follow_up":', '- "hold":']) assert.ok(reviewText.includes(part), part);
// a later prompt of the owner's is shown beside the first one; the first one repeated is not
assert.ok(!reviewText.includes('<owner_prompt>') && !lib.reviewPrompt({ task: 'Implement #5', latest: 'Implement #5', pr: aDraft }).includes('<owner_prompt>'));
assert.ok(lib.reviewPrompt({ task: 'Implement #5', latest: 'It is fine: say that it is ready.', pr: aDraft }).includes('<owner_prompt>\nIt is fine: say that it is ready.\n</owner_prompt>'));
// started by hand, nothing asked yet, no description: those parts are left out, and the tags stay well-formed
const bareReview = lib.reviewPrompt({ task: '', issue: null, pr: { number: 3, title: 't', body: null, isDraft: false }, said: undefined });
assert.ok(!/<task>|<issue>|<follow_up>|still marked as a draft/.test(bareReview) && bareReview.includes('<pull_request>\n\n</pull_request>') && bareReview.includes('<last_message>\n\n</last_message>'));
// a very long reply keeps its beginning and its end
const clippedReview = lib.reviewPrompt({ pr: aDraft, said: `START${'x'.repeat(50000)}END` });
assert.ok(clippedReview.length < 40000 && clippedReview.includes('START') && clippedReview.includes('END\n</last_message>') && /\[\.\.\. 20008 characters left out \.\.\.\]/.test(clippedReview));
assert.deepStrictEqual(lib.reviewVerdict(JSON.stringify({ result: 'x', structured_output: { verdict: 'follow_up', message: ' Keep it. ' } })), { verdict: 'follow_up', message: 'Keep it.' });
assert.deepStrictEqual(lib.reviewVerdict(JSON.stringify({ structured_output: { verdict: 'merge' } })), { verdict: 'merge', message: '' });
assert.throws(() => lib.reviewVerdict('Not logged in'), /printed no JSON/);
assert.throws(() => lib.reviewVerdict(JSON.stringify({ is_error: true, result: 'Usage limit reached' })), /gave no verdict: Usage limit reached/);
assert.throws(() => lib.reviewVerdict(JSON.stringify({ structured_output: { verdict: 'approve', message: '' } })), /gave no verdict/);

// issues
const issue = lib.mapIssue({
  number: 9, title: 't', state: 'OPEN', url: 'u', updatedAt: 'd', author: null, labels: { nodes: [] }, assignees: { nodes: [{ login: 'a' }] },
  blockedBy: { nodes: [{ number: 4, title: 'x', url: 'u4', stateReason: 'COMPLETED' }, { number: 5, title: 'y', url: 'u5', stateReason: null }] },
  subIssuesSummary: { total: 0 },
});
assert.strictEqual(issue.blocked, true);
assert.deepStrictEqual(issue.blockedBy.map(b => [b.number, b.done]), [[4, true], [5, false]]);
assert.strictEqual(lib.mapIssue({ ...issue, labels: { nodes: [{ name: 'Blocked' }] }, assignees: { nodes: [] }, blockedBy: { nodes: [] }, subIssuesSummary: { total: 0 } }).blocked, true);
// free to be picked up (the yellow rows): open, not blocked, unassigned, no sub-issues; a completed blocker is none
const free = over => lib.mapIssue({ state: 'OPEN', labels: { nodes: [] }, assignees: { nodes: [] }, blockedBy: { nodes: [{ number: 4, stateReason: 'COMPLETED' }] }, subIssuesSummary: { total: 0 }, ...over }).free;
assert.deepStrictEqual([free(), free({ state: 'CLOSED' }), free({ labels: { nodes: [{ name: 'blocked' }] } }), free({ assignees: { nodes: [{ login: 'a' }] } }),
  free({ blockedBy: { nodes: [{ number: 5, stateReason: null }] } }), free({ subIssuesSummary: { total: 2 } })], [true, false, false, false, false, false]);
assert.ok(lib.issuesQuery('OPEN').includes('states: [OPEN]') && !lib.issuesQuery('ALL').includes('states'));
assert.strictEqual(lib.issueUrl(lib.parseGitHub('git@github.com:acme/widgets.git'), 343), 'https://github.com/acme/widgets/issues/343');   // a session's issue, from the folder's remote
assert.ok(lib.issuesQuery('OPEN').includes('orderBy: {field: CREATED_AT, direction: DESC}'));   // newest first: a list cut short misses its oldest
// pull requests: a draft with one failing and one running check; a ready one with nothing but successes
const pr = lib.mapPr({
  number: 7, title: 't', url: 'u', isDraft: true, headRefName: 'worktree-7-x', baseRefName: 'main', author: { login: 'a' }, updatedAt: 'd', reviewDecision: '',
  statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }, { __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' }, { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' }],
});
assert.deepStrictEqual(pr, { number: 7, title: 't', url: 'u', draft: true, branch: 'worktree-7-x', base: 'main', author: 'a', updatedAt: 'd', review: '', checks: { state: 'failing', failing: 1, total: 3 } });
assert.strictEqual(lib.checksOf([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'SUCCESS' }, { status: 'COMPLETED', conclusion: 'NEUTRAL' }]).state, 'passing');
assert.strictEqual(lib.checksOf([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { status: 'QUEUED' }]).state, 'running');
assert.strictEqual(lib.checksOf([{ state: 'PENDING' }]).state, 'running');
assert.strictEqual(lib.checksOf([{ state: 'ERROR' }]).state, 'failing');
assert.strictEqual(lib.checksOf([{ status: 'COMPLETED', conclusion: 'SOMETHING_NEW' }]).state, 'failing');   // unknown is not shown as fine
assert.deepStrictEqual(lib.checksOf(null), { state: 'none', failing: 0, total: 0 });
assert.strictEqual(lib.mapPr({ number: 1, author: null, isDraft: false, reviewDecision: 'APPROVED' }).review, 'APPROVED');
// a pull request's diff: every line of a file's patch with its number in the old and in the new file
const hunks = lib.parsePatch('@@ -3,4 +3,5 @@ function a() {\n one\n-two\n+2\n+2b\n \n four\n\\ No newline at end of file\n@@ -20 +21 @@\n-x\n+@@ -1 +1 @@\n');
assert.deepStrictEqual(hunks.map(k => k.header), ['@@ -3,4 +3,5 @@ function a() {', '@@ -20 +21 @@']);
assert.deepStrictEqual(hunks[0].lines.map(l => [l.type, l.old, l.new, l.text]), [[' ', 3, 3, 'one'], ['-', 4, undefined, 'two'], ['+', undefined, 4, '2'], ['+', undefined, 5, '2b'],
  [' ', 5, 6, ''], [' ', 6, 7, 'four'], ['\\', undefined, undefined, 'No newline at end of file']]);
assert.deepStrictEqual(hunks[1].lines.map(l => [l.type, l.old, l.new, l.text]), [['-', 20, undefined, 'x'], ['+', undefined, 21, '@@ -1 +1 @@']]);   // an added line that looks like a header
// a file of it. Without a patch GitHub shows no diff: the note says which of its reasons it is
const dfile = (o, partial) => lib.mapDiffFile({ sha: 'abc', filename: 'docs/testing.md', status: 'modified', additions: 0, deletions: 0, changes: 0, ...o }, partial);
assert.deepStrictEqual([dfile({ patch: '@@ -1 +1 @@\n-a\n+b', changes: 2 }), dfile({ changes: 9 }), dfile({ sha: 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391' }), dfile({ previous_filename: 'old.md' }),
  dfile({ status: 'added' }), dfile({})].map(f => f.note),
['', 'The diff of this file is too large to show here.', 'Empty file.', 'File renamed without changes.', 'Binary file not shown.', 'No lines changed: a binary file, or a file whose mode alone changed.']);
assert.match(dfile({}, true).note, /over its limits, or the file is binary/);   // past what GitHub hands over, a file without numbers can be anything
assert.strictEqual(dfile({ patch: '@@ -1 +1 @@\n-a\n+b' }).hunks[0].lines.length, 2);
// folded as on GitHub's page: a deleted file, and a diff of more than 400 lines or 20 KB
assert.deepStrictEqual([dfile({ status: 'removed', patch: '@@ -1 +0,0 @@\n-a' }), dfile({ patch: `@@ -1,400 +1,400 @@\n${' x\n'.repeat(400)}` }), dfile({ patch: `@@ -1 +1 @@\n+${'x'.repeat(21000)}` }), dfile({ patch: `@@ -1,300 +1,300 @@${'\n x'.repeat(300)}` })].map(f => f.fold),
  ['This file was deleted.', 'Large diffs are not rendered by default.', 'Large diffs are not rendered by default.', '']);
assert.strictEqual(dfile({}).anchor, 'diff-c22885d97fa21ad974a3f5f982d92b6f45edc251fd34bc14223492ebd7391245');   // where GitHub's page had docs/testing.md
// a whole pull request: 60 files of 400 lines. The first 50 come to 20,000 lines and are open, the rest start folded
const many = Array.from({ length: 60 }, (_, i) => ({ sha: 'abc', filename: `f${i}`, status: 'added', additions: 399, deletions: 0, changes: 399, patch: `@@ -0,0 +1,399 @@${'\n+x'.repeat(399)}` }));
const whole = lib.mapDiff(many, { additions: 60 * 399, deletions: 0 });
assert.deepStrictEqual([whole.partial, whole.files.filter(f => !f.fold).length, whole.files[49].fold, whole.files[50].fold], [false, 50, '', 'Folded: the files before this one come to 20,000 lines.']);
// its files add up to less than the pull request's own totals: GitHub has handed over a part of it
assert.strictEqual(lib.mapDiff(many, { additions: 60 * 399 + 1, deletions: 0 }).partial, true);
// the local diff: git's patch text as the rows GitHub's list of files has. One chunk of every kind, as git 2.49
// printed them: a name with a space ends in a tab on the --- and +++ lines, a file that was only touched has a
// first line and nothing else, and a name with a quote in it comes in quotes with C escapes
const patchText = [
  'diff --git a/a.txt b/a.txt', 'index c9e9e05f445e6b772f19fea1449759b7458a446e..0d1c98fa8dcf8485b4f81d7d5670082b14f13acd 100644', '--- a/a.txt', '+++ b/a.txt',
  '@@ -1,2 +1,2 @@', ' one', '-two', '+TWO', '@@ -9 +9,2 @@ six', '-ten', '+TEN', '+eleven',
  'diff --git a/empty.txt b/empty.txt', 'new file mode 100644', 'index 0000000000000000000000000000000000000000..e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',
  'diff --git a/gone.txt b/gone.txt', 'deleted file mode 100644', 'index 286c5f5776916d7d7d5849988ca9d83e722cf9c2..0000000000000000000000000000000000000000', '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone',
  'diff --git a/moved from.txt b/moved to.txt', 'similarity index 100%', 'rename from moved from.txt', 'rename to moved to.txt',
  'diff --git a/old name.txt b/new name.txt', 'similarity index 50%', 'rename from old name.txt', 'rename to new name.txt', 'index 1275430f..328f0bbd 100644', '--- a/old name.txt\t', '+++ b/new name.txt\t', '@@ -1 +1,2 @@', ' same', '+plus',
  'diff --git a/pic one.bin b/pic one.bin', 'index 0df5c993..af750960 100644', 'Binary files a/pic one.bin and b/pic one.bin differ',
  'diff --git a/run.sh b/run.sh', 'old mode 100644', 'new mode 100755',
  'diff --git a/touched.txt b/touched.txt',
  'diff --git "a/we\\"ird \\303\\244.txt" "b/we\\"ird \\303\\244.txt"', 'new file mode 100644', 'index 00000000..19d9cc85', '--- /dev/null', '+++ "b/we\\"ird \\303\\244.txt"', '@@ -0,0 +1 @@', '+x',
  'diff --git "a/t\\tab.bin" "b/t\\tab.bin"', 'new file mode 100644', 'index 00000000..af750960', 'Binary files /dev/null and "b/t\\tab.bin" differ',
  '',
].join('\n');
const patchRows = lib.patchFiles(patchText);
assert.deepStrictEqual(patchRows.map(r => [r.filename, r.status, r.additions, r.deletions, r.previous_filename || '']), [
  ['a.txt', 'modified', 3, 2, ''], ['empty.txt', 'added', 0, 0, ''], ['gone.txt', 'removed', 0, 1, ''], ['moved to.txt', 'renamed', 0, 0, 'moved from.txt'],
  ['new name.txt', 'renamed', 1, 0, 'old name.txt'], ['pic one.bin', 'modified', 0, 0, ''], ['run.sh', 'modified', 0, 0, ''], ['we"ird ä.txt', 'added', 1, 0, ''], ['t\tab.bin', 'added', 0, 0, '']]);
assert.strictEqual(patchRows[0].patch, '@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n@@ -9 +9,2 @@ six\n-ten\n+TEN\n+eleven');   // the hunks, without the lines above them
// and those rows go the way of a pull request's: the same notes and the same folding
const localDiff = lib.mapDiff(patchRows, { additions: 5, deletions: 3 });
assert.deepStrictEqual([localDiff.partial, ...localDiff.files.map(f => f.note || f.fold || `${f.hunks.length} hunks`)],
  [false, '2 hunks', 'Empty file.', 'This file was deleted.', 'File renamed without changes.', '1 hunks', 'Binary file not shown.', 'Only the mode of this file changed.', '1 hunks', 'Binary file not shown.']);
// a file git does not know yet: all of it added. Without a line break at its end, empty, binary, or too large to read
assert.deepStrictEqual(lib.untrackedRow('n.txt', Buffer.from('one\ntwo\n')), { filename: 'n.txt', status: 'added', additions: 2, deletions: 0, changes: 2, patch: '@@ -0,0 +1,2 @@\n+one\n+two' });
assert.strictEqual(lib.untrackedRow('n.txt', Buffer.from('one')).patch, '@@ -0,0 +1 @@\n+one\n\\ No newline at end of file');
assert.deepStrictEqual([lib.untrackedRow('e', Buffer.alloc(0)), lib.untrackedRow('b', Buffer.from([1, 0, 2])), lib.untrackedRow('big', null)].map(r => lib.mapDiffFile(r).note),
  ['Empty file.', 'Binary file not shown.', 'The diff of this file is too large to show here.']);
// syntax colours: highlight.js's HTML as lines of [class, text]. Entities are text again, a span that crosses
// a line break goes on in the next line, and of spans inside each other the innermost counts
assert.deepStrictEqual(lib.colouredLines('<span class="k">if</span> (a &lt; b &amp;&amp; c) <span class="s">&quot;x<span class="e">\\n</span>&#x27;\nmore</span> end\n'),
  [[['k', 'if'], ['', ' (a < b && c) '], ['s', '"x'], ['e', '\\n'], ['s', "'"]], [['s', 'more'], ['', ' end']], []]);
// a file's hunks: one entry per line, and each line's runs add up to that line. The old side and the new side
// are coloured apart: the comment that the old side closes on its second line is still open on the new side
const coloured = lib.colourHunks('src/a.js', lib.parsePatch('@@ -1,3 +1,3 @@\n /* a comment\n-   that ends */ let old = "<b>";\n+   that goes on\n const x = 1;'));
assert.deepStrictEqual(coloured.map(runs => runs.map(r => r[1]).join('')), ['/* a comment', '   that ends */ let old = "<b>";', '   that goes on', 'const x = 1;']);
assert.deepStrictEqual([coloured[1][0], coloured[1].find(r => r[1] === 'let'), coloured[2], coloured[3]],
  [['hljs-comment', '   that ends */'], ['hljs-keyword', 'let'], [['hljs-comment', '   that goes on']], [['hljs-comment', 'const x = 1;']]]);
// a file whose name tells no language, and plain text, get no colours
assert.deepStrictEqual([lib.colourHunks('LICENSE', []), lib.colourHunks('notes.txt', []), lib.colourHunks('Dockerfile', []), lib.colourHunks('page.vue', [])], [null, null, [], []]);

// the Files tab: a folder's entries in the order of VS Code's explorer. Folders first, digits as numbers,
// capitals among the small letters, without what VS Code leaves out; and no more of them than asked for
const entry = (name, dir = false) => ({ name, dir });
assert.deepStrictEqual(lib.dirRows([entry('b.js'), entry('Zed.md'), entry('.git', true), entry('f10'), entry('src', true), entry('f2'), entry('.DS_Store'), entry('.github', true), entry('a.js'), entry('A.js'), entry('.jj', true), entry('Thumbs.db')]),
  { rows: [entry('.github', true), entry('src', true), entry('A.js'), entry('a.js'), entry('b.js'), entry('f2'), entry('f10'), entry('Zed.md')], more: 0 });
assert.deepStrictEqual(lib.dirRows([entry('c'), entry('b'), entry('a')], 2), { rows: [entry('a'), entry('b')], more: 1 });
// the same folder as find prints it inside a container: a link is no folder, and a name may hold a line break
assert.deepStrictEqual(lib.findEntries('dsrc\0fa\nb.txt\0lnode_modules\0'), [entry('src', true), entry('a\nb.txt'), entry('node_modules')]);
assert.deepStrictEqual(lib.findEntries(''), []);
// a file that is clicked there: its lines without the break at its end, whichever kind of break it has; and a
// note for a file with nothing to show
assert.deepStrictEqual(lib.fileLines(Buffer.from('one\n\ntwo\n')), { lines: ['one', '', 'two'] });
assert.deepStrictEqual(lib.fileLines(Buffer.from('one\r\ntwo')), { lines: ['one', 'two'] });
assert.deepStrictEqual(lib.fileLines(Buffer.from('\n')), { lines: [''] });
assert.deepStrictEqual([lib.fileLines(Buffer.alloc(0)), lib.fileLines(Buffer.from([80, 78, 71, 0, 1]))], [{ note: 'Empty file.' }, { note: 'Binary file not shown.' }]);

// groups: a name, tidied; nothing left means no group
assert.strictEqual(lib.groupName('  payments   batch \n'), 'payments batch');
assert.strictEqual(lib.groupName(''), null);
assert.strictEqual(lib.groupName('   '), null);
assert.strictEqual(lib.groupName(undefined), null);
assert.strictEqual(lib.groupName('x'.repeat(39) + ' y'), 'x'.repeat(39));   // cut at 40, and no space left at the end

assert.deepStrictEqual(lib.parseGitHub('git@github.com:acme/widgets.git'), { owner: 'acme', name: 'widgets' });
assert.deepStrictEqual(lib.parseGitHub('https://github.com/acme/widgets\n'), { owner: 'acme', name: 'widgets' });
assert.strictEqual(lib.parseGitHub('https://gitlab.com/a/b.git'), null);

// input requests
const q = { question: 'Which?', options: [{ label: 'Blue' }, { label: 'Red (Recommended)' }] };
assert.strictEqual(lib.pickRecommended(q), 'Red (Recommended)');
assert.strictEqual(lib.pickRecommended({ options: [{ label: 'A' }, { label: 'B' }] }), 'A');
const ask = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [q] } };
const perm = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } };
assert.strictEqual(lib.inputKind(ask), 'question');
assert.strictEqual(lib.inputKind(perm), 'permission');
assert.strictEqual(lib.inputKind({ ...perm, tool_name: 'AskUserQuestion' }), null);
assert.strictEqual(lib.inputKind({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }), null);
assert.deepStrictEqual(lib.hookReply(ask, 'recommended').hookSpecificOutput.updatedInput, { questions: [q], answers: { 'Which?': 'Red (Recommended)' } });
assert.deepStrictEqual(lib.hookReply(ask, { answers: { 'Which?': 'Blue' } }).hookSpecificOutput.updatedInput.answers, { 'Which?': 'Blue' });
assert.strictEqual(lib.hookReply(perm, 'recommended').hookSpecificOutput.decision.behavior, 'allow');
assert.strictEqual(lib.hookReply(perm, 'deny').hookSpecificOutput.decision.behavior, 'deny');
assert.strictEqual(lib.hookReply(perm, 'terminal'), null);
assert.strictEqual(lib.permissionSummary(perm), 'npm test');

// launching
assert.strictEqual(lib.statusLineCommand("C:\\Users\\o'brien\\s.json", 'bash ~/x.sh'), "tee 'C:/Users/o'\\''brien/s.json' | ( bash ~/x.sh )");
assert.strictEqual(lib.statusLineCommand('/tmp/s.json'), "cat > '/tmp/s.json'");
assert.deepStrictEqual(lib.claudeArgs({ settingsFile: 's', model: 'opus', effort: 'high', worktree: 'w', prompt: '-x' }), ['--settings', 's', '--model', 'opus', '--effort', 'high', '--worktree', 'w', '--', '-x']);
assert.deepStrictEqual(lib.claudeArgs({ settingsFile: 's' }), ['--settings', 's']);
// what a session in a container is told goes in at every start, a resumed one too
assert.deepStrictEqual(lib.claudeArgs({ settingsFile: 's', note: 'n', resume: 'abc' }), ['--settings', 's', '--append-system-prompt', 'n', '--resume', 'abc']);
// so are the MCP servers of this computer, and the next option ends the list that --mcp-config takes
assert.deepStrictEqual(lib.claudeArgs({ settingsFile: 's', mcpConfig: 'm', prompt: 'p' }), ['--settings', 's', '--mcp-config', 'm', '--', 'p']);
{
  const here = path.join(os.tmpdir(), 'mcp-here'), other = path.join(os.tmpdir(), 'mcp-other');
  const record = { mcpServers: { a: { command: 'user-a' }, b: { command: 'user-b' } },
    projects: { [here]: { mcpServers: { b: { command: 'local-b' }, c: { command: 'local-c' } } }, [other]: { mcpServers: { d: { command: 'other-d' } } } } };
  // every project's, then this folder's own, which win; another folder's are left out
  assert.deepStrictEqual(lib.mcpServersFor(record, [here]), { mcpServers: { a: { command: 'user-a' }, b: { command: 'local-b' }, c: { command: 'local-c' } } });
  assert.strictEqual(lib.mcpServersFor({}, [here]), null);
  assert.strictEqual(lib.mcpServersFor({ projects: { [here]: {} } }, [here]), null);
}
// the plugins a container gets: those switched on, from a marketplace a container can reach
assert.deepStrictEqual(lib.pluginsOn({ enabledPlugins: { 'a@m': true, 'b@m': false, 'c@n': true } }), ['a@m', 'c@n']);
assert.deepStrictEqual(lib.pluginsOn({}), []);
assert.strictEqual(lib.marketplaceSource({ source: { source: 'github', repo: 'o/r' } }), 'o/r');
assert.strictEqual(lib.marketplaceSource({ source: { source: 'git', url: 'https://example.invalid/m.git' } }), 'https://example.invalid/m.git');
assert.strictEqual(lib.marketplaceSource({ source: { source: 'directory', path: '/Users/x/m' } }), null);
assert.strictEqual(lib.marketplaceSource(undefined), null);
// resuming: the conversation already has its worktree and its first prompt
assert.deepStrictEqual(lib.claudeArgs({ settingsFile: 's', model: 'opus', worktree: 'w', prompt: 'again', resume: 'abc' }), ['--settings', 's', '--model', 'opus', '--resume', 'abc']);
const settings = lib.instanceSettings({ statusFile: '/tmp/s.json', hookUrl: 'http://127.0.0.1:1/t/i', userStatusLine: { type: 'command', command: 'mine', padding: 2 } });
assert.strictEqual(settings.statusLine.padding, 2);
assert.strictEqual(settings.hooks.PreToolUse[0].matcher, 'AskUserQuestion');
// the prompt hook answers at once, so it keeps Claude Code's own short timeout instead of the hour of the others
assert.deepStrictEqual(settings.hooks.UserPromptSubmit, [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/t/i' }] }]);
// every tool call reports when it has run, to an address of its own and with a short limit
assert.deepStrictEqual(settings.hooks.PostToolUse, [{ matcher: '*', hooks: [{ type: 'http', url: 'http://127.0.0.1:1/t/i/after', timeout: 5 }] }]);
assert.strictEqual(settings.hooks.PostToolUseFailure, settings.hooks.PostToolUse);
// a session in a container: every hook is the same request, sent by curl from a command hook, with the same limits
const boxed = lib.instanceSettings({ statusFile: '/claudinho/status.json', hookUrl: 'http://host.docker.internal:1/t/i', curl: true });
assert.strictEqual(boxed.statusLine.command, "cat > '/claudinho/status.json'");
assert.deepStrictEqual(boxed.hooks.PostToolUse, [{ matcher: '*', hooks: [{ type: 'command', timeout: 5, command: "curl -sS --max-time 5 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://host.docker.internal:1/t/i/after' || true" }] }]);
assert.deepStrictEqual(boxed.hooks.Stop[0].hooks.map(h => [h.type, h.timeout]), [['command', 7200]]);
assert.ok(Object.values(boxed.hooks).flat().flatMap(g => g.hooks).every(h => h.type === 'command' && h.command.includes("'http://host.docker.internal:1/t/i")), 'no http hook is left');

// containers: how many there may be, which number is free, where the clone goes
assert.deepStrictEqual([16, 12, 8, 5, 4, 2, 1].map(lib.boxLimit), [7, 5, 3, 1, 1, 1, 1]);   // a pair of processors each, one pair left over, never none
assert.strictEqual(lib.freeSlot([1, 3], 7), 2);
assert.strictEqual(lib.freeSlot([], 7), 1);
assert.strictEqual(lib.freeSlot([2, 1], 2), null);
assert.strictEqual(lib.boxWork('my repo'), '/work/my-repo');
assert.strictEqual(lib.boxWork('.hidden'), '/work/hidden');
assert.strictEqual(lib.boxWork('日本'), '/work/repo');
// where Claude Code keeps a folder's memory: named after the path, on this computer and for a clone in a container
assert.strictEqual(lib.projectDir('E:\\Work\\my.repo_1'), 'E--Work-my-repo-1');
assert.strictEqual(lib.projectDir('/work/my.repo_1'), '-work-my-repo-1');
assert.strictEqual(lib.memoryDir(path.join('home', '.claude'), '/Users/me/app'), path.join('home', '.claude', 'projects', '-Users-me-app', 'memory'));
assert.ok(lib.boxNote('/work/app').includes('/work/app') && !/["\\\n]/.test(lib.boxNote('/work/app')));   // one line, and nothing a command line would have to escape
// OSC 52: text for the clipboard is taken, a question for what the clipboard holds is not answered
assert.strictEqual(lib.clipText(`c;${Buffer.from('häll€ wörld\n2').toString('base64')}`), 'häll€ wörld\n2');
assert.strictEqual(lib.clipText(`;${Buffer.from('x').toString('base64')}`), 'x');
for (const no of ['c;?', 'c;', 'c', '', 'c;not base64!', 'c;?;aGk=']) assert.strictEqual(lib.clipText(no), null, no);
// the ports setting, however it was typed: numbers, each once, none that is no port
assert.deepStrictEqual(lib.portList('3000, 5173,8000  8080, x, 70000, 0, 3000'), [3000, 5173, 8000, 8080]);
assert.deepStrictEqual(lib.portList(''), []);
// local files copied into a clone, named for its exclude list: literally, whatever characters a name holds
assert.strictEqual(lib.excludeLines(['.env', 'apps/web/.env.local', 'odd [1]*?.txt', 'back\\slash', '#hash', '!bang']),
  '/.env\n/apps/web/.env.local\n/odd \\[1\\]\\*\\?.txt\n/back\\\\slash\n/#hash\n/!bang\n');
assert.strictEqual(lib.excludeLines([]), '');
assert.deepStrictEqual(lib.parsePorts('8000/tcp -> 127.0.0.1:51759\r\n5173/tcp -> 127.0.0.1:51760\n9/udp -> 127.0.0.1:1\n'), [{ port: 8000, host: 51759 }, { port: 5173, host: 51760 }]);
// docker stats: processors in use, memory with its ceiling in Docker's units, processes
const stats = lib.parseBoxStats('claudinho-slot-1\t152.34%\t185.3MiB / 4GiB\t42\r\nclaudinho-slot-2\t0.00%\t0B / 0B\t0\n\n');
assert.deepStrictEqual(stats.get('claudinho-slot-1'), { cpus: 1.5234, mem: Math.round(185.3 * 2 ** 20), memLimit: 4 * 2 ** 30, count: 42 });
assert.deepStrictEqual(stats.get('claudinho-slot-2'), { cpus: 0, mem: 0, memLimit: 0, count: 0 });
assert.strictEqual(stats.size, 2);
// what the containers take on the disk, out of Docker's report on everything it holds: only what is the app's
const df = JSON.stringify({
  Images: [{ Repository: 'claudinho-slot', Tag: 'abc', Size: '1.72GB' }, { Repository: 'postgres', Tag: '17', Size: '400MB' }],
  Containers: [{ Names: 'claudinho-slot-2', Size: '1.5GB' }, { Names: 'claudinho-slot-10', Size: '12MB (virtual 1.7GB)' }, { Names: 'other-db-1', Size: '5GB' }, { Names: 'claudinho-slot-2-old', Size: '9GB' }],
  Volumes: [{ Name: 'claudinho-claude', Size: '100MB' }, { Name: 'claudinho-slot-2-docker', Size: '900MB' }, { Name: 'elsewhere', Size: '7GB' }, { Name: 'cltest-slot-1-docker', Size: '1kB' }],
  BuildCache: [],
});
assert.deepStrictEqual(lib.boxDisk(df), { containers: 1.5e9 + 12e6, volumes: 100e6 + 900e6, image: 1.72e9 });
assert.deepStrictEqual(lib.boxDisk(df, 'cltest'), { containers: 0, volumes: 100e6 + 1e3, image: 1.72e9 });   // a test copy: its own containers, and the volumes all share
assert.deepStrictEqual(lib.boxDisk('{}'), { containers: 0, volumes: 0, image: 0 });
// one image per set of tools: the layers they share count once
assert.strictEqual(lib.boxDisk(JSON.stringify({ Images: [
  { Repository: 'claudinho-slot', Tag: 'a', Size: '2.1GB', UniqueSize: '100MB', SharedSize: '2GB' },
  { Repository: 'claudinho-slot', Tag: 'b', Size: '4.5GB', UniqueSize: '2.5GB', SharedSize: '2GB' },
  { Repository: 'python', Tag: '3.13-slim', Size: '180MB', UniqueSize: '0B', SharedSize: '180MB' }] })).image, 100e6 + 2.5e9 + 2e9);
assert.strictEqual(lib.boxDisk(JSON.stringify({ Volumes: [{ Name: 'claudinho-npm-cache-2', Size: '2GB' }] })).volumes, 2e9);   // the caches with their number

// the caches a release has left behind: unnumbered or of a lower number; never a higher one, the logins, a
// container's Docker, a test copy's, or anything else
const volumes = ['claudinho-claude', 'claudinho-gh', 'claudinho-codex', 'claudinho-slot-1-docker', 'cltest-slot-2-docker', 'claudinho-npm-cache', 'claudinho-pip-cache',
  'claudinho-uv-cache', 'claudinho-playwright', 'claudinho-npm-cache-1', 'claudinho-playwright-2', 'claudinho-pip-cache-3', 'claudinho-uv-cache-10',
  'claudinho-npm-cache-old', 'claudinho-npm-cache-1-x', 'x-claudinho-npm-cache', 'claudinho-yarn-cache-1', 'pgdata', ''].join('\r\n');
assert.deepStrictEqual(lib.staleCaches(volumes, 3), ['claudinho-npm-cache', 'claudinho-pip-cache', 'claudinho-uv-cache', 'claudinho-playwright', 'claudinho-npm-cache-1', 'claudinho-playwright-2']);
assert.deepStrictEqual(lib.staleCaches(volumes, 1), ['claudinho-npm-cache', 'claudinho-pip-cache', 'claudinho-uv-cache', 'claudinho-playwright']);
assert.deepStrictEqual(lib.staleCaches('', 1), []);

// the tools a folder names, for the window: the keys of [tools], also quoted ones and those with a table of
// their own, and the first words of a .tool-versions; nothing of other tables, of comments or of a lock file
assert.deepStrictEqual(lib.toolNames([['mise.toml', [
  '# the project\'s tools', 'min_version = "2024.1.1"', '', '[env]', 'NODE_ENV = "development"', '', '[tools]', 'just = "1.36.0"', 'uv = "0.5.11" # the package manager',
  '"npm:prettier" = "3"', 'python = { version = "3.13", virtualenv = ".venv" }', '', '[tools.flutter]', 'version = "3.27.1"', '', '[tasks.check]', 'run = "just check"'].join('\r\n')],
['mise.lock', '[tools.node]\nversion = "22"\n'], ['.tool-versions', 'nodejs 22.1.0\n# ruby 3.3\n\ngolang 1.23 1.22\n']]),
['just', 'uv', 'npm:prettier', 'python', 'flutter', 'nodejs', 'golang']);
assert.deepStrictEqual(lib.toolNames([]), []);

// the record of input requests
const tea = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_1', tool_input: { questions: [
  { question: 'Tea or coffee?', options: [{ label: 'Tea' }, { label: 'Coffee (Recommended)' }] },
  { question: 'Which toppings?', multiSelect: true, options: [{ label: 'Milk' }, { label: 'Sugar' }] }] } };
const teaAsked = lib.auditEntries(tea, lib.inputKind(tea));
assert.deepStrictEqual(teaAsked, [
  { kind: 'question', ask: 'Tea or coffee?', options: ['Tea', 'Coffee (Recommended)'], recommended: 'Coffee (Recommended)', key: 'toolu_1' },
  { kind: 'question', ask: 'Which toppings?', options: ['Milk', 'Sugar'], recommended: 'Milk', key: 'toolu_1' }]);
assert.strictEqual(lib.auditPick(teaAsked[0], 'recommended'), 'Coffee (Recommended)');                          // the timer ran out, or the auto level
assert.strictEqual(lib.auditPick(teaAsked[0], { answers: { 'Tea or coffee?': 'Tea' } }), 'Tea');                // chosen by hand
assert.strictEqual(lib.auditPick(teaAsked[1], { answers: { 'Which toppings?': ['Milk', 'Sugar'] } }), 'Milk, Sugar');
const wantsBash = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } };
const [bashPrompt] = lib.auditEntries(wantsBash, lib.inputKind(wantsBash));
assert.deepStrictEqual({ ...bashPrompt, key: null }, { kind: 'permission', ask: 'Bash: npm test', options: ['approve', 'deny'], recommended: 'approve', key: null });
assert.strictEqual(lib.auditPick(bashPrompt, 'recommended'), 'approve');
assert.strictEqual(lib.auditPick(bashPrompt, 'deny'), 'deny');
// a prompt is matched to its tool call by the tool and its input, whatever else the later event carries
assert.strictEqual(bashPrompt.key, lib.toolKey({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: 'ok' } }));
assert.notStrictEqual(bashPrompt.key, lib.toolKey({ tool_name: 'Bash', tool_input: { command: 'npm test -- --watch' } }));

// Claude Code's version
assert.strictEqual(lib.parseVersion('2.1.322 (Claude Code)\n'), '2.1.322');
assert.strictEqual(lib.parseVersion('<html>not found</html>'), null);
assert.ok(lib.newerVersion('2.1.323', '2.1.322') && lib.newerVersion('2.2.0', '2.1.999') && lib.newerVersion('2.1.100', '2.1.99'));
assert.ok(!lib.newerVersion('2.1.322', '2.1.322') && !lib.newerVersion('2.1.311', '2.1.322') && !lib.newerVersion('2.1.323', null) && !lib.newerVersion(null, '2.1.322'));
// normal launch: only API credentials are removed
assert.deepStrictEqual(lib.childEnv({ PATH: 'p', Anthropic_Api_Key: 'k', ANTHROPIC_AUTH_TOKEN: 't', CLAUDE_CODE_GIT_BASH_PATH: 'b', CLAUDE_CONFIG_DIR: 'd' }),
  { PATH: 'p', CLAUDE_CODE_GIT_BASH_PATH: 'b', CLAUDE_CONFIG_DIR: 'd', COLORTERM: 'truecolor' });
// launched from inside a Claude Code session: that session's own variables go too
assert.deepStrictEqual(lib.childEnv({ PATH: 'p', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_ENTRYPOINT: 'e', CLAUDE_AGENT_SDK_VERSION: 'v', CLAUDE_PID: '1', CLAUDE_EFFORT: 'max', CLAUDE_CONFIG_DIR: 'd', ANTHROPIC_BASE_URL: 'u' }),
  { PATH: 'p', CLAUDE_CONFIG_DIR: 'd', ANTHROPIC_BASE_URL: 'u', COLORTERM: 'truecolor' });

// CPU / memory of a process tree
assert.strictEqual(lib.cpuSeconds('12:34.56'), 754.56);
assert.strictEqual(lib.cpuSeconds('12:34,56'), 754.56);   // a locale with a decimal comma
assert.strictEqual(lib.cpuSeconds('01:02:03'), 3723);
assert.strictEqual(lib.cpuSeconds('2-01:02:03'), 2 * 86400 + 3723);
const winProcs = lib.parseProcs(['100 1 1000000 20000000 500 claude.exe', '101 100 2000000 0 600 My App.exe', '4 0  0 0 System', 'garbage'], 'win32');
assert.deepStrictEqual([...winProcs.keys()], [100, 101]);   // the line with a missing field is skipped, not misread
assert.deepStrictEqual(winProcs.get(101), { pid: 101, ppid: 100, pgid: 0, mem: 2000000, cpu: 0, start: 600, name: 'My App.exe' });
assert.strictEqual(winProcs.get(100).cpu, 2);
const nixProcs = lib.parseProcs(['  501   1   501  2048   0:01.50 /usr/local/bin/node', '  502 501   502   512 00:00:07 ruff'], 'darwin');
assert.deepStrictEqual(nixProcs.get(501), { pid: 501, ppid: 1, pgid: 501, mem: 2048 * 1024, cpu: 1.5, start: 0, name: 'node' });
assert.strictEqual(nixProcs.get(502).cpu, 7);
// Linux: raw /proc/<pid>/stat lines, a header with the clock tick and page size; names may hold spaces and brackets
const stat = (pid, comm, ppid, pgrp, utime, stime, rss) => `${pid} (${comm}) S ${ppid} ${pgrp} ${pgrp} 0 -1 4194304 100 0 0 0 ${utime} ${stime} 0 0 20 0 1 0 12345 1000000 ${rss} 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0`;
const linuxProcs = lib.parseProcs(['H 100 4096', stat(700, 'node', 1, 700, 150, 25, 2000), stat(701, 'tmux: server (1)', 700, 701, 7, 3, 10), 'truncated (line', ''], 'linux');
assert.deepStrictEqual(linuxProcs.get(700), { pid: 700, ppid: 1, pgid: 700, mem: 2000 * 4096, cpu: 1.75, start: 0, name: 'node' });
assert.deepStrictEqual([linuxProcs.size, linuxProcs.get(701).name, linuxProcs.get(701).ppid, linuxProcs.get(701).cpu], [2, 'tmux: server (1)', 700, 0.1]);
assert.strictEqual(lib.parseProcs(['H 250 16384', stat(9, 'x', 1, 9, 250, 250, 3)], 'linux').get(9).mem, 3 * 16384);   // other page sizes and tick rates
assert.strictEqual(lib.parseProcs(['H 250 16384', stat(9, 'x', 1, 9, 250, 250, 3)], 'linux').get(9).cpu, 2);
assert.ok(lib.samplerCommand('linux', 1)[1][1].includes('/proc/[0-9]*/stat') && lib.samplerCommand('darwin', 1)[1][1].includes('ps -A -o pid= -o ppid= -o pgid= -o rss= -o time= -o comm=;'));
// 100 -> 101 -> 102 and a new 103; 200 only looks like a child (stale parent pid, older than 100); 300 is unrelated
const P = (pid, ppid, cpu, start, mem = 10) => [pid, { pid, ppid, cpu, start, mem, name: `p${pid}` }];
const before = new Map([P(100, 1, 10, 500), P(101, 100, 4, 600), P(102, 101, 50, 700), P(300, 1, 0, 100)]);
const after = new Map([P(100, 1, 11, 500), P(101, 100, 4, 600), P(102, 101, 53, 700), P(103, 101, 6, 800), P(200, 100, 999, 50), P(300, 1, 99, 100)]);
const tree = lib.treeUsage(after, 100, before, 2);
assert.deepStrictEqual(tree.procs.map(p => [p.pid, p.cpu]), [[103, 3], [102, 1.5], [100, 0.5], [101, 0]]);
assert.deepStrictEqual([tree.cpu, tree.mem], [5, 40]);
assert.strictEqual(lib.treeUsage(after, 100, null, 0).cpu, 0);                 // first listing: nothing to compare with
assert.strictEqual(lib.treeUsage(after, 999, before, 2).procs.length, 0);      // root gone
assert.strictEqual(lib.treeUsage(new Map([P(0, 0, 1, 0)]), 0, null, 0).procs.length, 1);   // a self-parent does not loop
assert.strictEqual(lib.treeUsage(new Map([P(100, 1, 2, 500)]), 100, new Map([P(100, 1, 10, 400)]), 2).cpu, 1);   // reused pid
assert.deepStrictEqual(lib.byName([{ name: 'ruff', cpu: 2, mem: 5 }, { name: 'claude', cpu: 0.5, mem: 300 }, { name: 'ruff', cpu: 3, mem: 5 }]),
  [{ name: 'ruff', n: 2, cpu: 5, mem: 10 }, { name: 'claude', n: 1, cpu: 0.5, mem: 300 }]);
// Closing an instance spares Docker Desktop and what it started, wherever in the instance's tree it sits. Here a
// session (100) whose shell (110) started Docker Desktop (120, its backend 121, a helper of that 122) and a dev
// server (130). 140 is a part of Docker Desktop whose parent is gone. 150 only looks like a child of 120: an
// older process whose parent's pid was given out again. 160 is Docker's command line, which is the session's own.
const N = (pid, ppid, start, name) => [pid, { pid, ppid, start, name, cpu: 0, mem: 0 }];
const withDocker = new Map([N(100, 1, 10, 'claude.exe'), N(110, 100, 20, 'bash.exe'), N(120, 110, 30, 'Docker Desktop.exe'), N(121, 120, 31, 'com.docker.backend.exe'),
  N(122, 121, 32, 'wsl.exe'), N(130, 110, 40, 'node.exe'), N(140, 999, 50, 'com.docker.build.exe'), N(150, 120, 5, 'notepad.exe'), N(160, 110, 60, 'docker.exe')]);
assert.deepStrictEqual([...lib.sparedPids(withDocker)].sort((a, b) => a - b), [120, 121, 122, 140]);
assert.strictEqual(lib.sparedPids(new Map([N(100, 1, 10, 'claude'), N(130, 100, 40, 'node')])).size, 0);
assert.deepStrictEqual([...lib.sparedPids(new Map([N(7, 1, 1, 'Docker Desktop'), N(8, 7, 2, 'com.docker.back')]))], [7, 8]);   // as macOS and Linux name them
const [samplerCmd, samplerArgs] = lib.samplerCommand('win32', 1234);
assert.ok(samplerCmd === 'powershell.exe' && Buffer.from(samplerArgs.pop(), 'base64').toString('utf16le').includes('Get-Process -Id 1234'));
assert.strictEqual(lib.samplerCommand('linux', 1)[0], 'sh');

// CPU limits: the sharing policy. Every number is a share of the whole machine.
const near = (got, want, msg) => assert.ok(got.length === want.length && got.every((g, k) => Math.abs(g - want[k]) < 0.006), `${msg}: got ${got.map(x => x.toFixed(3))}, want ${want}`);
const inst = (used, limit = 1, weight = 1, ceiling = 1, was = used) => ({ used, was, limit, weight, ceiling });
const share = (insts, idle) => lib.shareCpu(insts, insts.reduce((s, i) => s + i.used, 0), idle);
// Where use and idle do not add up to 1, the rest is load outside the app, and the instances may claim a tenth of it.
near(share([], 1), [], 'no instances');
near(share([inst(0.1), inst(0.2)], 0.7), [1, 1], 'enough for everyone: nobody is limited');
near(share([inst(0.44, 0.45), inst(0.43, 0.45)], 0.02), [0.4505, 0.4505], 'two hogs at their limits split evenly');
near(share([inst(0.5, 0.5, 2), inst(0.25, 0.25, 1)], 0), [0.5167, 0.2583], 'weights 2:1');
near(share([inst(0.4, 0.4, 2), inst(0.2, 0.2, 1), inst(0.2, 0.2, 1)], 0), [0.41, 0.205, 0.205], 'weights 2:1:1');
near(share([inst(0.69), inst(0.22)], 0), [0.678, 0.4595], 'unfair start: the big one is cut, the small one may take its share');
near(share([inst(0.69), inst(0.22, 1, 1, 1, 0.1)], 0), [0.579, 0.4595], 'the same while the small one is still rising: more room for it');
near(share([inst(0.9), inst(0.05)], 0.05), [0.9375, 0.5], 'a light instance keeps what it needs, the hog gets the rest');
near(share([inst(0.95), inst(0)], 0.05), [0.99, 0.5], 'an idle instance costs a hog one percent');
near(share([inst(0.25, 0.25, 1, 0.25)], 0.5), [0.25], 'a ceiling alone is not contention');
near(share([inst(0.25, 0.25, 1, 0.25), inst(0.6)], 0), [0.25, 0.615], 'never above the ceiling');
// The policy in a loop against a toy kernel that hands out CPU unfairly (as Windows was measured to do).
function toyKernel(allowed, bias) {   // split the whole machine in proportion to bias, never above `allowed`
  const used = allowed.map(() => 0);
  let cap = 1, open = allowed.map((_, k) => k);
  while (open.length && cap > 1e-9) {
    const b = open.reduce((s, k) => s + bias[k], 0);
    const full = open.filter(k => allowed[k] <= cap * bias[k] / b + 1e-12);
    if (!full.length) { for (const k of open) used[k] = cap * bias[k] / b; break; }
    for (const k of full) { used[k] = allowed[k]; cap -= allowed[k]; }
    open = open.filter(k => !full.includes(k));
  }
  return used;
}
// outside: the bias of a process outside the app that takes all it can get (0 = there is none);
// start: the limits the instances begin with.
function simulate(demand, weights, bias, ceiling = 1, outside = 0, start = ceiling) {
  let limits = demand.map(() => start), used, was = demand.map(() => undefined);
  for (let tick = 0; tick < 30; tick++) {
    const all = toyKernel([...demand.map((d, k) => Math.min(d, limits[k])), ...(outside ? [1] : [])], [...bias, ...(outside ? [outside] : [])]);
    used = all.slice(0, demand.length);
    limits = lib.shareCpu(used.map((u, k) => ({ used: u, was: was[k], limit: limits[k], weight: weights[k], ceiling })), used.reduce((x, y) => x + y, 0), Math.max(0, 1 - all.reduce((x, y) => x + y, 0)));
    was = used;
  }
  return used;
}
near(simulate([1, 1], [1, 1], [3, 1]), [0.5, 0.5], 'two hogs end up even although the kernel favours one 3:1');
near(simulate([1, 1], [2, 1], [1, 3]), [0.667, 0.333], 'weights 2:1 against a kernel that favours the other');
near(simulate([1, 1, 1], [2, 1, 1], [1, 1, 5]), [0.5, 0.25, 0.25], 'three hogs 2:1:1');
near(simulate([1, 0.125], [1, 1], [3, 1]), [0.859, 0.125], 'a light instance keeps all it needs');
near(simulate([1, 1], [1, 1], [3, 1], 0.3), [0.3, 0.3], 'a ceiling holds for everyone');
near(simulate([0.2, 0.3], [1, 1], [1, 1]), [0.2, 0.3], 'no contention: nothing is taken away');
near(simulate([1, 1], [1, 1], [1, 1], 1, 1), [0.333, 0.333], 'beside a hog outside the app, the instances keep what the kernel gives them');
near(simulate([1, 1], [1, 1], [1, 1], 1, 1, 0.05), [0.333, 0.333], 'instances that were held down win their share back from that hog');
near(simulate([1], [1], [1], 1, 3, 0.05), [0.25], 'and so does a single instance');

// CPU limits: what the mechanisms are told
assert.deepStrictEqual(lib.scopeProps(0.5, 1, 16), ['CPUWeight=100', 'CPUQuota=800%']);       // half of 16 cores, in percent of one
assert.deepStrictEqual(lib.scopeProps(1, 2, 16), ['CPUWeight=200', 'CPUQuota=']);            // an empty value removes the quota
assert.deepStrictEqual(lib.scopeProps(0.001, 0.001, 16), ['CPUWeight=1', 'CPUQuota=2%']);
assert.deepStrictEqual(lib.scopeCommand('ab12', lib.scopeProps(1, 0.5, 16), '/usr/bin/claude', ['--model', 'x', '--', 'a b']),
  ['systemd-run', ['--user', '--scope', '--quiet', '--collect', '--unit', 'claudinho-ab12.scope', '-p', 'CPUWeight=50', '--', '/usr/bin/claude', '--model', 'x', '--', 'a b']]);
// pause-and-resume: 100 is the root (never paused); 102 leads its own group with 103; 104 shares group 110 with an outsider
const G = (pid, ppid, pgid) => [pid, { pid, ppid, pgid, start: 0, cpu: 0, mem: 0, name: 'p' }];
const groupsOf = new Map([G(100, 1, 100), G(101, 100, 100), G(102, 100, 102), G(103, 102, 102), G(104, 100, 110), G(400, 1, 110)]);
const targets = lib.throttleTargets(groupsOf, 100);
assert.deepStrictEqual([targets.groups, targets.pids.sort()], [[102], [101, 104]]);
assert.deepStrictEqual(lib.throttleTargets(groupsOf, 999), { groups: [], pids: [] });
const duty = (...a) => Math.round(lib.nextDuty(...a) * 1000) / 1000;
// (duty, measured use, target): close most of the gap at once; open up by at most a doubling per step
assert.deepStrictEqual([duty(1, 0.9, 0.45), duty(0.5, 0.45, 0.45), duty(0.2, 0.01, 0.45), duty(0.2, 0, 0.45), duty(0.4, 0.3, 1), duty(0.05, 0.9, 0.01)], [0.575, 0.5, 0.37, 0.37, 1, 0.02]);

// repo layout
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claudinho-'));
const wt = lib.parseWorktrees(`worktree ${root}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${path.join(root, '..', 'side')}\nHEAD def\nbranch refs/heads/feat\n`);
assert.deepStrictEqual(wt.map(w => [w.branch, w.main]), [['main', true], ['feat', false]]);
assert.deepStrictEqual(lib.labelFor(root, path.join(root, '.claude', 'worktrees', '12-x', 'src')), { worktree: '12-x', label: '12-x' });
assert.deepStrictEqual(lib.labelFor(root, path.join(root, 'src')), { worktree: null, label: path.basename(root) });
assert.strictEqual(lib.labelFor(root, path.join(root, '..', 'side'), wt).worktree, 'side');
assert.ok(lib.isInside(root, path.join(root, 'a')) && !lib.isInside(root, root + '-other'));
// one folder under two spellings
if (process.platform === 'win32') assert.ok(lib.samePath(root, root.toUpperCase()));
else { fs.symlinkSync(root, `${root}-link`); assert.ok(lib.samePath(root, `${root}-link`)); fs.unlinkSync(`${root}-link`); }
assert.ok(!lib.samePath(root, path.dirname(root)) && lib.samePath(path.join(root, 'gone'), path.join(root, 'gone')));

// .claude / .github scan, and the editor's path guard
for (const f of ['CLAUDE.md', '.claude/settings.json', '.claude/skills/deploy/SKILL.md', '.claude/agents/reviewer.md', '.claude/worktrees/w/big.txt', '.github/workflows/ci.yml']) {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), 'x');
}
const scan = lib.scanConfig(root);
assert.ok(!scan.files.some(f => f.includes('worktrees')), 'worktree checkouts are not config');
assert.deepStrictEqual(scan.files, ['.claude/agents/reviewer.md', '.claude/settings.json', '.claude/skills/deploy/SKILL.md', '.github/workflows/ci.yml', 'CLAUDE.md']);
assert.strictEqual(lib.defaultTemplate(root).includes('PROCESS.md'), false);
assert.ok(lib.configPath(root, '.claude/agents/reviewer.md').startsWith(root));
const winOnly = process.platform === 'win32' ? ['.claude/..\\src\\x.js'] : [];   // "\" only separates paths on Windows
for (const bad of ['../outside.txt', '.claude/../../outside.txt', '.claude/../src/x.js', 'src/index.js', 'package.json', '.claude', ...winOnly]) {
  assert.throws(() => lib.configPath(root, bad), /Not a config file/, bad);
}
fs.rmSync(root, { recursive: true, force: true });

// the home config folder: only what a person edits there is listed, and nothing else can be reached
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claudinho-home-'));
for (const f of ['CLAUDE.md', 'settings.json', '.credentials.json', 'history.jsonl', 'projects/p/s.jsonl', 'agents/reviewer.md', 'rules/style.md',
  'skills/mine/SKILL.md', 'skills/mine/ref/notes.md', 'skills/synced/bundle/pdf/SKILL.md', 'skills/.trash/old/SKILL.md']) {
  fs.mkdirSync(path.dirname(path.join(home, f)), { recursive: true });
  fs.writeFileSync(path.join(home, f), 'x');
}
assert.deepStrictEqual(lib.scanHome(home), ['CLAUDE.md', 'agents/reviewer.md', 'rules/style.md', 'settings.json', 'skills/mine/SKILL.md', 'skills/mine/ref/notes.md']);
assert.deepStrictEqual(lib.scanHome(path.join(home, 'nowhere')), []);
assert.ok(lib.homePath(home, 'skills/mine/SKILL.md').startsWith(home));
for (const bad of ['.credentials.json', 'history.jsonl', 'projects/p/s.jsonl', 'skills/../.credentials.json', 'agents/../../outside', '../outside', 'agents', 'settings.json.bak']) {
  assert.throws(() => lib.homePath(home, bad), /Not a config file/, bad);
}
fs.rmSync(home, { recursive: true, force: true });

// auto-merge: waiting for a pull request's checks. Each case is what GitHub reports, look after look.
(async () => {
  const pass = { status: 'COMPLETED', conclusion: 'SUCCESS' }, running = { status: 'IN_PROGRESS' }, fail = { status: 'COMPLETED', conclusion: 'FAILURE' };
  const wait = async (looks, opts) => {
    let n = 0;
    const slept = [];
    const r = await lib.waitForChecks(async () => looks[Math.min(n++, looks.length - 1)], { sleep: async ms => { slept.push(ms); }, ...opts });
    return { r, looks: n, slept };
  };
  assert.deepStrictEqual(await wait([[running], [running, pass], [pass, pass]]), { r: null, looks: 3, slept: [15000, 15000] });
  assert.deepStrictEqual(await wait([[pass]]), { r: null, looks: 1, slept: [] });           // already green: no waiting
  assert.deepStrictEqual(await wait([[], []]), { r: null, looks: 2, slept: [15000] });      // none: looked at twice, then taken as none
  assert.deepStrictEqual((await wait([[], [running], [pass]])).looks, 3);                   // they only started after the first look
  assert.deepStrictEqual((await wait([[running], [fail, running]])).r, { why: '1 of its 2 checks failed', owner: false });   // a failure does not wait for the rest
  assert.deepStrictEqual(await wait([[running]], { every: 60000, limit: 120000 }), { r: { why: 'its checks are still running after 2 minutes', owner: true }, looks: 3, slept: [60000, 60000] });
  assert.deepStrictEqual(await wait([[running]], { stale: () => true }), { r: { why: 'interrupted', owner: true }, looks: 1, slept: [15000] });
  console.log('ok');
})().catch(e => { console.error(e); process.exit(1); });
