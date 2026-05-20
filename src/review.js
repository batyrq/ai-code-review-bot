import { Octokit } from '@octokit/rest';
import fetch from 'node-fetch';

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = 'llama-3.3-70b-versatile';
const MAX_FILES = 10;
const MAX_DIFF_LINES = 200;
const MAX_TOTAL_LINES = 2000;

const SUPPORTED_EXTENSIONS = new Set([
  '.js', '.ts', '.py', '.go', '.java', '.rb', '.php',
  '.rs', '.cpp', '.c', '.cs', '.swift', '.kt',
]);

const SKIP_PATTERNS = [
  'package-lock.json',
  /\.lock$/,
  /\.min\.js$/,
  /\.min\.css$/,
  /^dist\//,
  /^build\//,
  /^node_modules\//,
];

function shouldSkipFile(filename) {
  for (const pattern of SKIP_PATTERNS) {
    if (typeof pattern === 'string' && filename === pattern) return true;
    if (pattern instanceof RegExp && pattern.test(filename)) return true;
  }
  const ext = filename.slice(filename.lastIndexOf('.'));
  return !SUPPORTED_EXTENSIONS.has(ext);
}

function parseDiff(diffText) {
  const files = [];
  const parts = diffText.split(/^diff --git /m).filter(Boolean);

  for (const part of parts) {
    const lines = part.split('\n');
    const headerMatch = lines[0].match(/^a\/.+ b\/(.+)$/);
    if (!headerMatch) continue;
    const filename = headerMatch[1];
    files.push({ filename, diff: lines.slice(1).join('\n') });
  }

  return files;
}

async function callGroq(messages) {
  const response = await fetch(GROQ_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages,
      temperature: 0.2,
      max_tokens: 1024,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Groq API error ${response.status}: ${err}`);
  }

  const data = await response.json();
  return data.choices[0].message.content;
}

async function reviewFile(filename, diff) {
  const truncatedDiff = diff.split('\n').slice(0, MAX_DIFF_LINES).join('\n');

  const content = await callGroq([
    {
      role: 'system',
      content:
        'You are an expert code reviewer. Analyze the following code diff and provide a structured review. ' +
        'Focus on: bugs, security issues, performance problems, code style, best practices. ' +
        'Be concise and constructive. Return ONLY valid JSON, no markdown, no backticks.',
    },
    {
      role: 'user',
      content: `Review this diff for file: ${filename}\n\n${truncatedDiff}`,
    },
  ]);

  let parsed;
  try {
    parsed = JSON.parse(content.trim());
  } catch {
    throw new Error(`Invalid JSON from Groq for ${filename}: ${content.slice(0, 200)}`);
  }

  return parsed;
}

async function generateOverallSummary(fileReviews) {
  const summaries = fileReviews
    .map((r) => `${r.filename}: score=${r.score}, issues=${JSON.stringify(r.issues?.length ?? 0)}`)
    .join('\n');

  const content = await callGroq([
    {
      role: 'system',
      content:
        'You are an expert code reviewer producing an overall PR summary. ' +
        'Return ONLY valid JSON, no markdown, no backticks.',
    },
    {
      role: 'user',
      content:
        `Given these per-file reviews, produce an overall PR assessment:\n${summaries}\n\n` +
        'Return JSON: { "overall_score": <1-10>, "verdict": "<Approve|Request Changes|Comment>", ' +
        '"summary": "<2-3 sentence assessment>", "critical_count": <n>, "warning_count": <n>, "suggestion_count": <n> }',
    },
  ]);

  let parsed;
  try {
    parsed = JSON.parse(content.trim());
  } catch {
    throw new Error(`Invalid JSON from Groq for overall summary: ${content.slice(0, 200)}`);
  }

  return parsed;
}

function severityEmoji(severity) {
  if (severity === 'critical') return '🔴';
  if (severity === 'warning') return '🟡';
  return '💡';
}

function severityLabel(severity) {
  if (severity === 'critical') return 'Critical';
  if (severity === 'warning') return 'Warning';
  return 'Suggestion';
}

function buildReviewBody(overall, fileReviews, skippedFiles) {
  const verdictEmoji =
    overall.verdict === 'Approve' ? '✅' : overall.verdict === 'Request Changes' ? '❌' : '💬';

  const lines = [
    '## 🤖 AI Code Review',
    '',
    `**Overall Score: ${overall.overall_score}/10** | **Verdict: ${verdictEmoji} ${overall.verdict}**`,
    '',
    overall.summary,
    '',
    '---',
    '',
    '### 📊 Issues Found',
    '| Severity | Count |',
    '|----------|-------|',
    `| 🔴 Critical | ${overall.critical_count ?? 0} |`,
    `| 🟡 Warning | ${overall.warning_count ?? 0} |`,
    `| 💡 Suggestion | ${overall.suggestion_count ?? 0} |`,
    '',
    '---',
    '',
    '### 📁 File Reviews',
  ];

  for (const review of fileReviews) {
    lines.push(`#### \`${review.filename}\` — Score: ${review.score ?? '?'}/10`);
    if (review.summary) lines.push(review.summary);
    lines.push('');

    if (Array.isArray(review.issues) && review.issues.length > 0) {
      lines.push('**Issues:**');
      for (const issue of review.issues) {
        const emoji = severityEmoji(issue.severity);
        const label = severityLabel(issue.severity);
        const lineRef = issue.line ? ` (line ${issue.line})` : '';
        lines.push(`- ${emoji} **[${label}] ${issue.title}**${lineRef}`);
        if (issue.description) lines.push(`  ${issue.description}`);
        if (issue.suggestion) lines.push(`  > 💡 Fix: ${issue.suggestion}`);
      }
      lines.push('');
    }

    if (Array.isArray(review.positive) && review.positive.length > 0) {
      lines.push(`**✅ Done well:** ${review.positive.join(', ')}`);
      lines.push('');
    }

    lines.push('---');
    lines.push('');
  }

  if (skippedFiles.length > 0) {
    lines.push(`> ⚠️ Skipped files (API error or unsupported): ${skippedFiles.join(', ')}`);
    lines.push('');
  }

  lines.push('*Powered by Groq API · llama-3.3-70b-versatile*');

  return lines.join('\n');
}

function verdictToEvent(verdict) {
  if (verdict === 'Approve') return 'APPROVE';
  if (verdict === 'Request Changes') return 'REQUEST_CHANGES';
  return 'COMMENT';
}

async function main() {
  const { GROQ_API_KEY, GITHUB_TOKEN, PR_NUMBER, REPO } = process.env;

  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY is not set');
  if (!GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set');
  if (!PR_NUMBER || !REPO) throw new Error('PR_NUMBER and REPO must be set');

  const [owner, repo] = REPO.split('/');
  const pull_number = parseInt(PR_NUMBER, 10);

  const octokit = new Octokit({ auth: GITHUB_TOKEN });

  console.log(`Reviewing PR #${pull_number} in ${REPO}…`);

  // Fetch diff
  const diffResponse = await octokit.rest.pulls.get({
    owner,
    repo,
    pull_number,
    mediaType: { format: 'diff' },
  });

  const diffText = diffResponse.data;

  if (!diffText || typeof diffText !== 'string' || diffText.trim().length === 0) {
    await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: pull_number,
      body: '## 🤖 AI Code Review\n\nNo code changes detected in this PR.',
    });
    console.log('No diff found. Posted comment.');
    return;
  }

  const allFiles = parseDiff(diffText);
  const filteredFiles = allFiles.filter((f) => !shouldSkipFile(f.filename));

  // Check total lines
  const totalLines = filteredFiles.reduce((acc, f) => acc + f.diff.split('\n').length, 0);
  const isLarge = filteredFiles.length > MAX_FILES || totalLines > MAX_TOTAL_LINES;

  const filesToReview = filteredFiles.slice(0, MAX_FILES);

  if (filesToReview.length === 0) {
    await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: pull_number,
      body: '## 🤖 AI Code Review\n\nNo reviewable source files found in this PR (all files were filtered out).',
    });
    console.log('No reviewable files after filtering.');
    return;
  }

  const fileReviews = [];
  const skippedFiles = [];

  for (const file of filesToReview) {
    console.log(`Reviewing ${file.filename}…`);
    try {
      const review = await reviewFile(file.filename, file.diff);
      review.filename = review.filename || file.filename;
      fileReviews.push(review);
    } catch (err) {
      console.error(`Skipping ${file.filename}: ${err.message}`);
      skippedFiles.push(file.filename);
    }
  }

  if (fileReviews.length === 0) {
    await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: pull_number,
      body: '## 🤖 AI Code Review\n\n⚠️ All file reviews failed. Check GitHub Actions logs for details.',
    });
    return;
  }

  console.log('Generating overall summary…');
  let overall;
  try {
    overall = await generateOverallSummary(fileReviews);
  } catch (err) {
    console.error(`Overall summary failed: ${err.message}`);
    overall = {
      overall_score: '?',
      verdict: 'Comment',
      summary: 'Unable to generate overall summary.',
      critical_count: 0,
      warning_count: 0,
      suggestion_count: 0,
    };
  }

  let body = buildReviewBody(overall, fileReviews, skippedFiles);

  if (isLarge) {
    body =
      '> ⚠️ **Large PR detected.** Only the first 10 files were reviewed.\n\n' + body;
  }

  const event = verdictToEvent(overall.verdict);

  console.log(`Posting review (${event}) to PR #${pull_number}…`);
  await octokit.rest.pulls.createReview({
    owner,
    repo,
    pull_number,
    event,
    body,
  });

  console.log('Review posted successfully.');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
