#!/usr/bin/env node
// overengineering-meter — detect abstraction hell in your codebase
// Zero dependencies. Pure Node.js ES modules.

import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join, extname, relative, basename, dirname } from 'path';
import { cwd } from 'process';

// ─── CLI ARGS ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const roastMode = args.includes('--roast');
const extFilter = (() => {
  const idx = args.indexOf('--ext');
  return idx !== -1 ? args[idx + 1] : null;
})();
const topN = (() => {
  const idx = args.indexOf('--top');
  return idx !== -1 ? parseInt(args[idx + 1], 10) || 10 : null;
})();
const scanTarget = args.find(a => !a.startsWith('--') && a !== args[args.indexOf('--ext') + 1] && a !== args[args.indexOf('--top') + 1]) || '.';

// ─── CONSTANTS ───────────────────────────────────────────────────────────────

const DESIGN_PATTERN_KEYWORDS = [
  'Factory', 'Singleton', 'Observer', 'Strategy', 'Decorator',
  'Builder', 'Proxy', 'Command', 'Facade', 'Adapter'
];

const NAMING_RED_FLAGS = [
  'Manager', 'Handler', 'Controller', 'Provider', 'Factory', 'Service',
  'Helper', 'Util', 'Wrapper', 'Base', 'Abstract', 'Interface', 'Impl',
  'Adapter', 'Proxy', 'Decorator', 'Builder', 'Strategy', 'Facade',
  'Repository', 'Gateway'
];

const SUPPORTED_EXTENSIONS = new Set(['.js', '.ts', '.jsx', '.tsx', '.php']);

const IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'coverage',
  'vendor', '__pycache__', '.cache', 'out', '.turbo'
]);

// ─── FILE DISCOVERY ──────────────────────────────────────────────────────────

function collectFiles(dir) {
  const files = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    let stat;
    try { stat = statSync(full); } catch { continue; }
    if (stat.isDirectory()) {
      files.push(...collectFiles(full));
    } else {
      const ext = extname(entry).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) continue;
      if (extFilter && ext !== `.${extFilter}`) continue;
      files.push({ path: full, ext });
    }
  }
  return files;
}

// ─── ANALYSIS ENGINE ─────────────────────────────────────────────────────────

function analyzeFile(filePath) {
  let content;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = content.split('\n');
  const lineCount = lines.length;
  const findings = [];
  let score = 0;

  // ── 1. AbstractionHell™ ──────────────────────────────────────────────────

  const abstractClassMatches = content.match(/abstract\s+class\s+(\w+)/gi) || [];
  for (const match of abstractClassMatches) {
    const name = match.replace(/abstract\s+class\s+/i, '').trim();
    const extendCount = (content.match(new RegExp('extends\\s+' + name + '[\\s{<]', 'g')) || []).length;
    if (extendCount === 1) {
      score += 8;
      findings.push({ text: 'Abstract class `' + name + '` has exactly 1 implementation', pts: 8 });
    } else if (extendCount === 0) {
      score += 5;
      findings.push({ text: 'Abstract class `' + name + '` has 0 implementations (ghost abstraction)', pts: 5 });
    }
  }

  // Interfaces with 1 method (TS)
  const interfaceBlocks = content.match(/interface\s+\w+\s*\{[^}]+\}/g) || [];
  for (const block of interfaceBlocks) {
    const methods = block.match(/\w+\s*\([^)]*\)\s*:/g) || [];
    const props = block.match(/\w+\s*:/g) || [];
    const total = methods.length + props.length;
    if (total === 1) {
      score += 5;
      findings.push({ text: 'Interface with exactly 1 method/property — is a type alias not enough?', pts: 5 });
    }
  }

  // Factory creates 1 type
  const isFactory = /factory/i.test(basename(filePath)) || /class\s+\w*Factory\w*/i.test(content);
  if (isFactory) {
    const newCalls = (content.match(/new\s+\w+/g) || []);
    const uniqueNew = new Set(newCalls.map(s => s.replace(/new\s+/, '')));
    if (uniqueNew.size === 1) {
      score += 10;
      findings.push({ text: 'Factory creates exactly 1 type (' + [...uniqueNew][0] + ') — just use `new` directly', pts: 10 });
    }
  }

  // AbstractBaseManagerFactoryInterface style names
  const longNames = content.match(/\b[A-Z][a-zA-Z]{30,}\b/g) || [];
  for (const name of longNames) {
    const redFlagCount = NAMING_RED_FLAGS.filter(f => name.includes(f)).length;
    if (redFlagCount >= 3) {
      score += 12;
      findings.push({ text: 'Enterprise name detected: `' + name + '` (' + redFlagCount + ' red-flag words stacked)', pts: 12 });
    }
  }

  // ── 2. Design Pattern Overuse ────────────────────────────────────────────

  const patternHits = {};
  for (const kw of DESIGN_PATTERN_KEYWORDS) {
    const count = (content.match(new RegExp('\\b' + kw + '\\b', 'gi')) || []).length;
    if (count > 0) patternHits[kw] = count;
  }
  const distinctPatterns = Object.keys(patternHits).length;
  if (distinctPatterns > 5) {
    const pts = (distinctPatterns - 5) * 4;
    score += pts;
    findings.push({ text: distinctPatterns + ' design patterns in one file (' + Object.keys(patternHits).join(', ') + ')', pts });
  }

  // Event bus for simple things
  if (/eventbus|EventBus|event\.emit|\.on\(/i.test(content)) {
    const emitCount = (content.match(/\.emit\(/g) || []).length;
    if (emitCount > 0 && lineCount < 150) {
      score += 6;
      findings.push({ text: 'EventEmitter in a small file (' + lineCount + ' lines) — this could be a function call', pts: 6 });
    }
  }

  // DI container in tiny project
  if (/container\.bind|inversify|tsyringe|inject\(/i.test(content)) {
    score += 7;
    findings.push({ text: 'Dependency injection container — are you building a framework?', pts: 7 });
  }

  // ── 3. Abstraction Depth ─────────────────────────────────────────────────

  let maxIndentDepth = 0;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    const indent = line.length - trimmed.length;
    const depth = Math.floor(indent / 2);
    if (depth > maxIndentDepth) maxIndentDepth = depth;
  }
  if (maxIndentDepth > 7) {
    const pts = Math.min((maxIndentDepth - 7) * 3, 15);
    score += pts;
    findings.push({ text: 'Max nesting depth ' + maxIndentDepth + ' levels — callback hell or pyramid of doom', pts });
  }

  // Barrel files — only re-exports
  const nonEmptyLines = lines.filter(l => l.trim() && !l.trim().startsWith('//') && !l.trim().startsWith('*'));
  const reExportLines = nonEmptyLines.filter(l => /^export\s+.*from\s+['"]/.test(l.trim()));
  if (nonEmptyLines.length > 0 && reExportLines.length / nonEmptyLines.length > 0.8 && nonEmptyLines.length > 3) {
    const pts = 8;
    score += pts;
    findings.push({ text: 'Barrel file: ' + reExportLines.length + '/' + nonEmptyLines.length + ' lines are re-exports — is this indirection necessary?', pts });
  }

  // Wrapper classes with no added functionality
  const wrapperRe = /class\s+(\w*(?:Wrapper|Helper|Decorator)\w*)/gi;
  let wm;
  while ((wm = wrapperRe.exec(content)) !== null) {
    const methodDefs = (content.match(/\w+\s*\([^)]*\)\s*\{/g) || []).length;
    if (methodDefs <= 2) {
      score += 6;
      findings.push({ text: '`' + wm[1] + '` wraps something but adds ' + methodDefs + ' method(s) — what is the point?', pts: 6 });
    }
  }

  // ── 4. Naming Red Flags ──────────────────────────────────────────────────

  const namingDensity = {};
  for (const word of NAMING_RED_FLAGS) {
    const count = (content.match(new RegExp('\\b' + word + '\\b', 'g')) || []).length;
    if (count > 0) namingDensity[word] = count;
  }
  const totalNamingHits = Object.values(namingDensity).reduce((a, b) => a + b, 0);
  const per100 = lineCount > 0 ? (totalNamingHits / lineCount) * 100 : 0;
  if (per100 > 15) {
    const pts = Math.min(Math.floor(per100 / 5), 10);
    score += pts;
    findings.push({ text: per100.toFixed(1) + ' enterprise buzzwords per 100 lines — your naming convention is a job title generator', pts });
  }

  // ── 5. YAGNI Violations ──────────────────────────────────────────────────

  const yagniPatterns = [
    /TODO.*(?:for future|when we scale|eventually|someday|later|v2|v3)/gi,
    /FIXME.*(?:for future|when we scale|eventually|someday|later)/gi,
    /\/\/.*(?:might need|could use|just in case|placeholder|stub)/gi,
  ];
  let yagniCount = 0;
  for (const pat of yagniPatterns) {
    yagniCount += (content.match(pat) || []).length;
  }
  if (yagniCount > 0) {
    const pts = Math.min(yagniCount * 3, 12);
    score += pts;
    findings.push({ text: yagniCount + ' YAGNI comment(s) — building features for a product you have not shipped', pts });
  }

  // Generic parameter stacking (TS)
  const genericStack = content.match(/extends\s+\w+\s*<[^>]+>\s+extends/g) || [];
  if (genericStack.length > 0) {
    const pts = genericStack.length * 5;
    score += pts;
    findings.push({ text: genericStack.length + ' stacked generic constraints — your type system has opinions', pts });
  }

  // Defined but never called in same file
  const funcDefs = [];
  const funcDefRe = /function\s+(\w+)\s*\(/g;
  let fd;
  while ((fd = funcDefRe.exec(content)) !== null) {
    funcDefs.push(fd[1]);
  }
  const deadFuncs = funcDefs.filter(name => {
    const callCount = (content.match(new RegExp('\\b' + name + '\\s*\\(', 'g')) || []).length;
    return callCount <= 1;
  });
  if (deadFuncs.length > 2) {
    const pts = Math.min((deadFuncs.length - 2) * 2, 10);
    score += pts;
    findings.push({ text: deadFuncs.length + ' functions defined but never called in this file — dead code accumulation', pts });
  }

  // File too long with few real methods
  if (lineCount > 600) {
    const methodCount = (content.match(/(?:function\s+\w+|\w+\s*\([^)]*\)\s*(?::\s*\w+\s*)?\{)/g) || []).length;
    const realWork = Math.max(methodCount, 1);
    const ratio = lineCount / realWork;
    if (ratio > 150) {
      const pts = Math.min(Math.floor(ratio / 50), 10);
      score += pts;
      findings.push({ text: lineCount + ' lines, ~' + realWork + ' methods — that is ' + ratio.toFixed(0) + ' lines per method', pts });
    }
  }

  return {
    path: filePath,
    lineCount,
    score: Math.min(score, 50),
    findings: findings.sort((a, b) => b.pts - a.pts),
    namingDensity,
    maxIndentDepth,
    patternHits,
  };
}

// ─── PROJECT-LEVEL ANALYSIS ──────────────────────────────────────────────────

function analyzeProject(targetDir, fileResults) {
  const bonuses = [];
  let projectScore = 0;

  const configExtensions = new Set(['.json', '.yaml', '.yml', '.toml', '.ini']);
  let configCount = 0;
  try {
    const topEntries = readdirSync(targetDir);
    for (const entry of topEntries) {
      if (IGNORE_DIRS.has(entry)) continue;
      const ext = extname(entry).toLowerCase();
      const name = entry.toLowerCase();
      if (
        name.endsWith('.config.js') || name.endsWith('.config.ts') ||
        name.endsWith('.config.mjs') || name.endsWith('.rc') ||
        name.endsWith('.rc.js') || name.endsWith('.rc.json') ||
        (configExtensions.has(ext) && !name.includes('package'))
      ) {
        configCount++;
      }
    }
  } catch {}
  const sourceCount = fileResults.length;

  if (sourceCount > 0) {
    const ratio = configCount / sourceCount;
    if (ratio > 0.1) {
      const pts = Math.min(Math.floor(ratio * 20), 15);
      projectScore += pts;
      bonuses.push({ text: 'Config ratio ' + (ratio * 100).toFixed(0) + '% (' + configCount + ' config : ' + sourceCount + ' source files) — normal is <10%', pts });
    }
  }

  // Config that configures the config
  for (const r of fileResults.slice(0, 20)) {
    try {
      const c = readFileSync(r.path, 'utf8');
      if (/configConfig|metaConfig|configForConfig|configurationConfig/i.test(c)) {
        projectScore += 10;
        bonuses.push({ text: 'Config that configures the config — you have achieved configuration singularity', pts: 10 });
        break;
      }
    } catch {}
  }

  // Directory nesting depth
  const maxDirDepth = fileResults.reduce((max, f) => {
    const rel = relative(targetDir, dirname(f.path));
    const depth = rel === '.' ? 0 : rel.split(/[/\\]/).length;
    return Math.max(max, depth);
  }, 0);
  if (maxDirDepth > 4 && sourceCount < 20) {
    const pts = Math.min((maxDirDepth - 4) * 3, 12);
    projectScore += pts;
    bonuses.push({ text: maxDirDepth + ' directory nesting levels for ' + sourceCount + ' files — your folders have more layers than a wedding cake', pts });
  }

  // Abstract directory paths
  for (const f of fileResults) {
    const rel = relative(targetDir, f.path);
    if (/core[/\\]base|abstract[/\\]|interfaces[/\\]|base[/\\]abstract/i.test(rel)) {
      projectScore += 3;
      bonuses.push({ text: 'Deep abstraction directory: ' + rel, pts: 3 });
      break;
    }
  }

  // 1-function files
  const oneMethodFiles = fileResults.filter(r => {
    try {
      const c = readFileSync(r.path, 'utf8');
      const exports = (c.match(/export\s+(?:default\s+)?(?:function|class|const)/g) || []).length;
      return exports === 1 && r.lineCount < 30;
    } catch { return false; }
  });
  if (oneMethodFiles.length > sourceCount * 0.3 && oneMethodFiles.length > 3) {
    const pts = Math.min(oneMethodFiles.length, 10);
    projectScore += pts;
    bonuses.push({ text: oneMethodFiles.length + ' single-export files — extreme file fragmentation', pts });
  }

  return { projectScore: Math.min(projectScore, 30), bonuses, configCount, sourceCount, maxDirDepth };
}

// ─── SCORING & RATING ────────────────────────────────────────────────────────

function getScoreRating(score) {
  if (score <= 20) return { emoji: '✅', label: 'SANE', subtitle: 'clean, pragmatic code' };
  if (score <= 40) return { emoji: '🤔', label: 'SUSPICIOUS', subtitle: 'some unnecessary complexity' };
  if (score <= 60) return { emoji: '🏗️ ', label: 'ARCHITECT BRAIN', subtitle: "you've been reading too many design patterns" };
  if (score <= 80) return { emoji: '🌌', label: 'GALAXY BRAIN', subtitle: "solving tomorrow's problems today" };
  return { emoji: '🔭', label: 'ENTERPRISE ARCHITECT', subtitle: "congratulations, you've invented Java" };
}

function getRoastLines(score) {
  const all = [
    "You're either a genius or you haven't worked here long enough.",
    "You've dabbled in the dark arts. Put down the Gang of Four book.",
    "Your README probably has an 'Architecture Overview' section with a Miro board link.",
    "You added a caching layer to your hello world. Your future maintainers are crying.",
    "Senior Principal Staff Distinguished Engineer. Zero things ship. All things scale.",
    "Your AbstractBaseEntityManagerRepositoryFactory has 3 unit tests and 0 users.",
    "The onboarding doc for this codebase is a 47-slide deck.",
    "You solved a CRUD app with a hexagonal architecture and a saga pattern. Incredible.",
  ];
  if (score <= 20) return all.slice(0, 1);
  if (score <= 40) return all.slice(1, 2);
  if (score <= 60) return all.slice(2, 4);
  if (score <= 80) return all.slice(3, 6);
  return all.slice(4, 8);
}

// ─── RENDERING ───────────────────────────────────────────────────────────────

function bar(value, max) {
  const len = Math.min(Math.round((value / max) * 12), 12);
  return '█'.repeat(len);
}

function densityLabel(count) {
  if (count >= 15) return 'HIGH';
  if (count >= 8) return 'ELEVATED';
  if (count >= 4) return 'MODERATE';
  return 'LOW';
}

function truncate(str, len) {
  return str.length > len ? str.slice(0, len - 1) + '…' : str;
}

function padRight(str, len) {
  return str + ' '.repeat(Math.max(0, len - str.length));
}

function renderReport({ fileResults, projectAnalysis, totalScore, targetDir, allFiles }) {
  const rating = getScoreRating(totalScore);
  const totalLines = fileResults.reduce((s, r) => s + r.lineCount, 0);
  const rel = relative(cwd(), targetDir) || '.';
  const limit = topN || 5;
  const topOffenders = fileResults.filter(r => r.score > 0).slice(0, limit);

  // Aggregate naming density across all files
  const globalNaming = {};
  for (const r of fileResults) {
    for (const [word, count] of Object.entries(r.namingDensity)) {
      globalNaming[word] = (globalNaming[word] || 0) + count;
    }
  }
  const sortedNaming = Object.entries(globalNaming)
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  const out = [];
  out.push('');
  out.push('🔭 Overengineering Meter');
  out.push('─'.repeat(50));
  out.push('Scanning: ' + rel + '/ (' + allFiles.length + ' files, ' + totalLines.toLocaleString() + ' lines)');
  out.push('');
  out.push(rating.emoji + ' ' + rating.label + ' — Score: ' + totalScore + '/100');
  out.push('   ' + rating.subtitle);

  if (roastMode) {
    const roastLines = getRoastLines(totalScore);
    out.push('');
    for (const r of roastLines) {
      out.push('   💬 "' + r + '"');
    }
  }

  if (topOffenders.length > 0) {
    out.push('');
    out.push('Top Offenders:');
    for (const r of topOffenders) {
      const relPath = truncate(relative(targetDir, r.path), 48);
      const scoreBar = bar(r.score, 50);
      out.push('  ' + padRight(relPath, 50) + ' ' + scoreBar + ' +' + r.score + ' pts');
      for (const f of r.findings.slice(0, 3)) {
        out.push('    • ' + truncate(f.text, 72) + ' (+' + f.pts + ')');
      }
      out.push('    📄 ' + r.lineCount + ' lines | max nesting: ' + r.maxIndentDepth);
      out.push('');
    }
  }

  if (projectAnalysis.bonuses.length > 0) {
    out.push('Project-Level Issues:');
    for (const b of projectAnalysis.bonuses) {
      out.push('  • ' + b.text + ' (+' + b.pts + ')');
    }
    out.push('');
  }

  if (sortedNaming.length > 0) {
    out.push('Pattern Density (whole project):');
    for (const [word, count] of sortedNaming) {
      const label = densityLabel(count);
      out.push('  ' + padRight(word + ':', 18) + ' ' + count + ' occurrences (' + bar(count, 30) + ' ' + label + ')');
    }
    out.push('');
  }

  out.push('Config Files: ' + projectAnalysis.configCount + ' | Source Files: ' + projectAnalysis.sourceCount);
  if (projectAnalysis.sourceCount > 0) {
    const ratio = (projectAnalysis.configCount / projectAnalysis.sourceCount * 100).toFixed(0);
    out.push('Config Ratio: ' + ratio + '% (normal is <10%)');
  }
  out.push('');

  const simplificationPct = Math.min(Math.round(totalScore * 0.6), 80);
  if (totalScore > 20) {
    out.push('🧮 Would this work as fewer files? Probably yes.');
    out.push('   Estimated simplification: Remove ~' + simplificationPct + '% of abstractions, keep all functionality.');
    out.push('');
  }

  out.push('─'.repeat(50));
  out.push('Run with --roast for a more personal assessment.');
  out.push('Run with --top 10 to see more offenders.');
  out.push('');

  return out.join('\n');
}

// ─── MAIN ────────────────────────────────────────────────────────────────────

function main() {
  const targetDir = join(cwd(), scanTarget);

  if (!existsSync(targetDir)) {
    console.error('Path not found: ' + targetDir);
    process.exit(1);
  }

  const allFiles = collectFiles(targetDir);

  if (allFiles.length === 0) {
    console.log('\n🔭 Overengineering Meter');
    console.log('─'.repeat(50));
    console.log('No JS/TS/PHP files found in ' + (relative(cwd(), targetDir) || '.'));
    console.log('');
    process.exit(0);
  }

  const fileResults = allFiles
    .map(f => analyzeFile(f.path))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);

  const projectAnalysis = analyzeProject(targetDir, fileResults);

  const fileScoreSum = fileResults.reduce((s, r) => s + r.score, 0);
  const normalizedFileScore = Math.min(Math.round((fileScoreSum / Math.max(fileResults.length, 1)) * 2), 70);
  const totalScore = Math.min(normalizedFileScore + projectAnalysis.projectScore, 100);

  console.log(renderReport({ fileResults, projectAnalysis, totalScore, targetDir, allFiles }));
}

main();
