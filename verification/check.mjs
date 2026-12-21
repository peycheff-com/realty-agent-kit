// Check the model, re-read it with both kernel implementations, then
// challenge one safety property in each domain in disposable copies.
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

if (!process.env.ANTT_HOME) throw new Error('ANTT_HOME must point to the AnTT source tree.');
const home = resolve(process.env.ANTT_HOME);
const sourceOnly = process.argv.includes('--source-only');
const root = mkdtempSync(join(tmpdir(),'realty-claims-'));
const tests = [
  ['Budget','charge base rate = (base * rate + 5000)','charge base rate = (base * rate + 4999)'],
  ['Budget','price + budget ≤ total','price + budget + 1 ≤ total'],
  ['Reply','transition (replied id) _ = replied id','transition (replied id) _ = pending'],
  ['Reply','disclosure true false _ = withheld','disclosure true false _ = revealed 0'],
  ['Watch','update old (missing ∷ rest) = update old rest','update old (missing ∷ rest) = update zero rest'],
];
function run(cmd,args) {
  const { status,stdout,stderr,error,signal } = spawnSync(join(home,'target/release',cmd),args,{
    cwd:root,env:{...process.env,ANTT_CACHE_DIR:join(root,'artifacts')},encoding:'utf8',maxBuffer:16777216,
  });
  if (error || signal) throw error || new Error(signal);
  return {status,output:stdout+stderr};
}
function pass(cmd,args) {
  const result = run(cmd,args);
  if (result.status !== 0) throw new Error(result.output.slice(-5500));
  return result.output;
}

try {
  cpSync(new URL('./claims/src',import.meta.url),join(root,'src'),{recursive:true});
  mkdirSync(join(root,'artifacts'));
  writeFileSync(join(root,'antt-project.json'),JSON.stringify({
    name:'claims',mounts:{ std:join(home,'lib'),native:join(home,'lib/native') },'native-extensions':['nat'],
  }));
  const check = ['check','-j','2',...(sourceOnly ? ['--no-cache'] : []),'src'];
  const first = pass('antt',check);
  console.log(first.slice(-1180));
  for (const part of ['Budget','Reply','Watch']) {
    assert.match(first,new RegExp(part+'[.]antt: [1-9][0-9]* declaration[(]s[)] admitted, 0 rejected, 0 with holes'));
  }
  if (sourceOnly) {
    console.log('Source check only. No kernel replay requested.');
  } else {
    const checked = pass('antt-core',['--kernel','both','-j','2','--allow-native-ext','nat','artifacts']);
    console.log(checked.slice(-720));
    const replays = [...checked.matchAll(/([0-9]+) modules checked/g)];
    assert.equal(replays.length,2,'Expected one replay per kernel');
    assert.ok(replays.every(match=>Number(match[1]) >= 4),'Missing compiled modules');
  }
  for (const [part,before,after] of tests) {
    const path = join(root,'src',part+'.antt');
    const exact = readFileSync(path,'utf8');
    assert.ok(exact.includes(before));
    writeFileSync(path,exact.replace(before,after));
    const result = run('antt',check);
    writeFileSync(path,exact);
    assert.ok(result.status !== 0 && result.output.includes(part) &&
      !/unresolved name|not in scope|could not parse|unexpected token|panic|unknown option|resource limit/i.test(result.output),
      'Expected a proof failure in '+part+'\n'+result.output.slice(-1400));
    console.log('Rejected',after,result.output.split('\n').filter(Boolean).slice(0,2).join(' ').slice(0,250));
    pass('antt',check);
  }
  console.log('Restored and checked. Mutations rejected:',tests.length);
} finally {
  rmSync(root,{recursive:true,force:true});
}
