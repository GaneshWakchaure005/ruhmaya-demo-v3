import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = new URL('../docs/github-issues.json', import.meta.url);
const usage = 'Usage: node scripts/create-github-issues.mjs [--dry-run | --create | --update]';
const env = { ...process.env, GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' };
delete env.GH_REPO;

function gh(args) {
  const result = spawnSync('gh', args, { cwd: root, env, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  if (result.error) throw new Error(`Could not run gh: ${result.error.message}`);
  if (result.status !== 0) throw new Error(result.stderr.trim() || `gh exited with status ${result.status}`);
  return result.stdout.trim();
}

async function ghIssue(args, body) {
  const directory = await mkdtemp(join(tmpdir(), 'ruhmaya-issue-'));
  try {
    const bodyFile = join(directory, 'body.md');
    await writeFile(bodyFile, body, 'utf8');
    return gh([...args, '--body-file', bodyFile]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function validateIssues(issues) {
  if (!Array.isArray(issues) || !issues.length) throw new Error('The issue manifest is empty');

  const seen = new Set();
  for (const [index, issue] of issues.entries()) {
    const id = String(index + 1).padStart(2, '0');
    const prefix = `[${id}][${issue.area}] `;
    if (issue.id !== id || !['M1', 'M2', 'M3', 'SHARED'].includes(issue.area)
        || !issue.title?.startsWith(prefix) || !issue.title.slice(prefix.length).trim() || !issue.scope?.trim()) {
      throw new Error(`Invalid issue data for backlog item ${id}`);
    }
    if (!Array.isArray(issue.agentPrompt) || !issue.agentPrompt.length || issue.agentPrompt.some(line => !line.trim() || line.includes('\n'))) {
      throw new Error(`Invalid agent prompt for backlog item ${id}`);
    }

    const dependencies = [...issue.dependsOn, ...(issue.conditionalDependencies ?? []).map(dependency => dependency.id)];
    if (new Set(dependencies).size !== dependencies.length || dependencies.some(dependency => !seen.has(dependency))) {
      throw new Error(`Invalid dependency order for backlog item ${id}`);
    }
    seen.add(id);
  }
}

function marker(id) {
  return `<!-- ruhmaya-backlog:${id} -->`;
}

function issueBody(issue, numbers) {
  const dependencies = [
    ...issue.dependsOn.map(id => `- #${numbers.get(id)}`),
    ...(issue.conditionalDependencies ?? []).map(({ id, when }) => `- #${numbers.get(id)} · ${when}`)
  ];
  const sections = [issue.scope];
  if (dependencies.length) sections.push(`**Dependencies**\n\n${dependencies.join('\n')}`);
  if (issue.gates?.length) sections.push(`**Approval and release conditions**\n\n${issue.gates.map(gate => `- ${gate}`).join('\n')}`);
  sections.push('## agent_prompt', 'Implement this issue in the existing RUHMAYA project. Use `docs/project_features.md` for the agreed scope.');
  sections.push(issue.agentPrompt.map(instruction => `- ${instruction}`).join('\n'));
  sections.push(marker(issue.id));
  return sections.join('\n\n') + '\n';
}

async function updateIssues(issues, matches, repo) {
  const missing = issues.filter(issue => !matches.has(issue.id));
  if (missing.length) throw new Error(`Missing GitHub issues for backlog items ${missing.map(issue => issue.id).join(', ')}`);

  const numbers = new Map([...matches].map(([id, issue]) => [id, issue.number]));
  let updated = 0;
  for (const issue of issues) {
    const match = matches.get(issue.id);
    const body = issueBody(issue, numbers);
    if (match.body?.trimEnd() === body.trimEnd()) continue;

    try {
      await ghIssue(['issue', 'edit', String(match.number), '--repo', repo], body);
    } catch (error) {
      throw new Error(`Could not update backlog item ${issue.id}: ${error.message}. Rerun --update to resume.`);
    }
    updated += 1;
    console.log(`Updated ${issue.title} ${match.url}`);
  }

  console.log(`${issues.length} issues total, ${updated} updated, ${issues.length - updated} already current.`);
}

async function main() {
  const [mode = '--dry-run', ...extra] = process.argv.slice(2);
  if (mode === '--help' && !extra.length) {
    console.log(usage);
    console.log('The default lists planned issues. --create publishes missing issues in dependency order. --update syncs existing issue descriptions.');
    return;
  }
  if (extra.length || !['--dry-run', '--create', '--update'].includes(mode)) throw new Error(usage);

  const { hostname, repository, issues } = JSON.parse(await readFile(manifest, 'utf8'));
  validateIssues(issues);
  const connected = JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner,url,hasIssuesEnabled']));
  if (new URL(connected.url).hostname !== hostname || connected.nameWithOwner.toLowerCase() !== repository.toLowerCase()) {
    throw new Error(`Expected ${hostname}/${repository} but found ${connected.url}`);
  }
  if (!connected.hasIssuesEnabled) throw new Error(`Issues are disabled for ${repository}`);

  const result = gh([
    'api', '--hostname', hostname, '--paginate', `repos/${repository}/issues?state=all&per_page=100`,
    '--jq', '.[] | select(.pull_request == null) | {number,title,body,url: .html_url}'
  ]);
  const existing = result ? result.split('\n').map(line => JSON.parse(line)) : [];
  const matches = new Map();
  for (const issue of issues) {
    const candidates = existing.filter(item => item.title === issue.title || item.body?.includes(marker(issue.id)));
    if (candidates.length > 1) throw new Error(`Multiple GitHub issues match backlog item ${issue.id}`);
    if (candidates.length === 1) matches.set(issue.id, candidates[0]);
  }
  if (new Set([...matches.values()].map(issue => issue.number)).size !== matches.size) {
    throw new Error('A GitHub issue matches more than one backlog item');
  }

  const repo = `${hostname}/${repository}`;
  if (mode === '--update') {
    console.log(`Updating descriptions on ${connected.url}`);
    await updateIssues(issues, matches, repo);
    return;
  }

  console.log(`${mode === '--create' ? 'Publishing to' : 'Dry run for'} ${connected.url}`);
  const numbers = new Map();
  let created = 0;
  for (const issue of issues) {
    const match = matches.get(issue.id);
    if (match) {
      numbers.set(issue.id, match.number);
      console.log(`Exists  ${issue.title} ${match.url}`);
    } else if (mode === '--dry-run') {
      console.log(`Planned ${issue.title}`);
    } else {
      let url;
      try {
        url = await ghIssue(['issue', 'create', '--repo', repo, '--title', issue.title], issueBody(issue, numbers));
      } catch (error) {
        throw new Error(`Could not publish backlog item ${issue.id}: ${error.message}. Rerun --create to resume.`);
      }
      const number = Number(new URL(url).pathname.split('/').at(-1));
      if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`GitHub returned an unexpected issue URL for backlog item ${issue.id}`);
      numbers.set(issue.id, number);
      created += 1;
      console.log(`Created ${issue.title} ${url}`);
    }
  }

  console.log(`${issues.length} issues total, ${matches.size} existing, ${mode === '--create' ? `${created} created` : `${issues.length - matches.size} planned`}.`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
