// An area suggestion is never a geocode. Match the public catalogue in
// memory before a reader decides whether to open or compare an area.
(() => {
  const clean=value=>String(value??'').normalize('NFD').toLowerCase()
    .replace(/\p{M}/gu,'').replace(/[^\p{L}\d]+/gu,' ').trim();
  const dictionary=globalThis.RealtyAreaNames;
  const aliases=new Map();
  const entry=(country,code,name)=>({country,code,name});
  function add(raw,value){
    const key=clean(raw);
    if(!key)return;
    const values=aliases.get(key)||[];
    if(!values.some(v=>v.country===value.country&&v.code===value.code))values.push(value);
    aliases.set(key,values);
  }
  for(const [country,items] of Object.entries(dictionary)){
    for(const [code,name,local] of items){
      const simple=country==='it'?name.split('/').at(-1).split(',')[0].trim():name;
      const place=entry(country,code,simple);
      for(const token of [code,name,local,simple])add(token,place);
      if(country==='fr'){
        const placeName=name.match(/^(Paris|Lyon|Marseille) (\d+)/);
        if(placeName)add(placeName[1]+' '+placeName[2],place);
      }
    }
  }
  for(const name of ['Лозенец','Лозенце','Lozenets','Lozenec'])add(name,entry('bg','lozenets','Лозенец'));
  const capital=entry('gb','city-of-westminster','Westminster');
  for(const name of ['Вестминстере','Вестминстер'])add(name,capital);
  function lookup(name,country){
    let key=clean(name);
    key=key.replace(/^(париж|париже) /,'paris ').replace(/^(paris|lyon|marseille) 0?(\d{1,2})(?:e|er|eme|й)?$/,'$1 $2');
    return (aliases.get(key)||[]).filter(el=>!country||country===el.country);
  }
  function select(country,code){
    const key=country?.toLowerCase();
    if(!Object.hasOwn(dictionary,key))return null;
    const row=dictionary[key].find(a=>a[0]===code);
    return row?entry(key,code,key==='it'?row[1].split('/').at(-1).split(',')[0].trim():row[1]):null;
  }
  function suggest(cc,title){
    const country=cc?.toLowerCase();
    if(!Object.hasOwn(dictionary,country))return null;
    const heading=String(title||'').slice(0,320);
    const matches=new Map();
    const append=el=>{ if(el)matches.set(el.code,el); };
    const tokens=clean(heading);
    if(country==='fr'){
      for(const [,value] of tokens.matchAll(/\bparis (0?[1-9]|1\d|20)(?:er|e|eme)\b/g))append(select('fr',String(75100+Number(value))));
      for(const [,value] of tokens.matchAll(/\b750(0[1-9]|1\d|20)\b/g))append(select('fr',String(75100+Number(value))));
    }
    if(country==='it'&&!/\bmilano?\b/.test(tokens))return null;
    if(country==='it'){
      for(const [,value] of tokens.matchAll(/\bomi ([a-z]\d{1,3})\b/g))append(select('it',value));
    }
    for(const piece of heading.split(/[|,;·–—]/)){
      const term=clean(piece);
      if(term.length<4||/^\d+$/.test(term))continue;
      for(const hit of lookup(term,country))append(hit);
    }
    return matches.size===1?[...matches.values()][0]:null;
  }
  globalThis.RealtyAreas=Object.freeze({lookup,select,suggest});
})();
