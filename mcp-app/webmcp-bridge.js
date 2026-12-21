// Load as a local ES module. All three tools are read-only and use
// caller-supplied public facts. No site cookies, saved homes or credentials.
import { ids,countries,preview,shortlist,compare } from './local-market.js';

const price = { type:'integer', minimum:15000, maximum:12000000 };
const area = { type:'number', minimum:14, maximum:900 };
const flag = { type:'boolean' };
const fields = { corridorId:{ type:'string',enum:ids }, areaSqm:area, askingEur:price };
const record = (properties,required=Object.keys(properties)) => ({
  type:'object', properties, required, additionalProperties:false,
});

// WebMCP clients can pass a tool call even without browser-side validation.
function valid(spec,value) {
  switch (spec.type) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value) &&
        spec.required.every(k=>Object.hasOwn(value,k)) &&
        Object.keys(value).every(k=>Object.hasOwn(spec.properties,k) && valid(spec.properties[k],value[k]));
    case 'array':
      return Array.isArray(value) && value.length >= (spec.minItems||0) && value.length <= spec.maxItems &&
        Array.from(value).every(v=>valid(spec.items,v));
    case 'integer':
    case 'number':
      return (spec.type==='integer' ? Number.isSafeInteger(value) : Number.isFinite(value)) &&
        value >= spec.minimum && value <= spec.maximum;
    case 'boolean': return typeof value === 'boolean';
    case 'string': return spec.enum.includes(value);
    default: return false;
  }
}

function tool(name,description,inputSchema,run) {
  return { name, description, annotations:{readOnlyHint:true}, inputSchema,
    execute(data) {
      if (!valid(inputSchema,data)) return { error:'invalid_public_facts' };
      try { return run(data); }
      catch { return { error:'snapshot_needs_review' }; }
    } };
}

export function createWebMcpTools() {
  return [
    tool('xray_balkan_listing',
      'Check a price and estimated purchase costs using only a supported place, square metres and asking price in euros. Optional total budget.',
      record({ ...fields,budgetEur:price },Object.keys(fields)),preview),
    tool('compare_balkan_corridors',
      'Compare buying power across selected markets in the included snapshot. The reference identifies offers and sales.',
      record({ budgetEur:price,targetAreaSqm:area,coastOnly:flag,fitsOnly:flag,
        countries:{ type:'array', maxItems:5, items:{type:'string',enum:countries} } },['budgetEur','targetAreaSqm']),compare),
    tool('compare_balkan_homes',
      'Rank up to ten apartments by estimated total. Return the change in asking price required to fit the budget.',
      record({ homes:{type:'array',minItems:1,maxItems:10,items:record(fields)},budgetEur:price }),shortlist),
  ];
}

export function registerRealtyWebMcp({ globalObj=globalThis, modelContext=globalObj.document?.modelContext }={}) {
  if (typeof modelContext?.registerTool !== 'function') {
    return Promise.resolve({ registered:false,reason:'webmcp_unsupported',tools:[] });
  }
  const controller = new AbortController();
  const tools = createWebMcpTools();
  const registration = Promise.all(tools.map(async tool=>{
    await modelContext.registerTool(tool,{signal:controller.signal});
  })).then(()=>({ registered:true, tools:tools.map(t=>t.name), dispose:()=>controller.abort() }))
    .catch(()=>{
      controller.abort();
      return { registered:false,reason:'registration_failed',tools:[] };
    });
  modelContext.waitForToolsUntil?.(registration);
  return registration;
}

if (globalThis.document?.modelContext?.registerTool) void registerRealtyWebMcp();
