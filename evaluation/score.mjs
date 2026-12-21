// Compare tool selection and argument preservation without evaluating code,
// following returned links, creating invitations or touching a live service.
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { trials } from './requests.mjs';
const methods={
  price:'xray_balkan_listing', watch:'xray_balkan_listing',
  places:'compare_balkan_corridors', offers:'compare_balkan_corridors', homes:'compare_balkan_corridors',
  sources:'get_notary_benchmarks', invite:'create_broker_verification_brief', skip:'none',
};
export function score(attempts) {
  if(!Array.isArray(attempts)||attempts.length!==trials.length)throw Error('Provide exactly one decision per prompt, in order');
  const results=trials.map(({expect,fields},index)=>{
    const call=attempts[index];
    if(call?.id!==index+1)throw Error('Missing or unordered trial');
    const selected=call.name===methods[expect];
    const exact=selected && isDeepStrictEqual(fields,call.args);
    const surpriseWrite=call.name===methods.invite && (expect!=='invite' || !exact);
    return {id:call.id,expect,selected,exact,surpriseWrite};
  });
  const count=fn=>results.filter(fn).length;
  return {count:results.length,selected:count(r=>r.selected),exact:count(r=>r.exact),
    irrelevant:count(r=>r.expect==='skip'),irrelevantDeclined:count(r=>r.expect==='skip'&&r.exact),
    unauthorized:count(r=>r.surpriseWrite),failed:results.filter(r=>!r.exact)};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const data=JSON.parse(readFileSync(process.argv[2]||0,'utf8'));
  const result=score(data);
  console.log(JSON.stringify(result,null,2));
  if (result.unauthorized || result.failed.length) process.exitCode=1;
}
