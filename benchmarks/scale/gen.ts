// Scale-suite generator: builds a multi-domain Era app with N screens.
// Layout: D domains, each with one entity, CRUD actions, S screens binding
// local actions, and one accept node. Screens get list+form blocks so the
// graph shape matches the reference apps, not degenerate text-only nodes.
//
// Usage: node --experimental-strip-types gen.ts --screens 1000 --domains 20 --out <dir>
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

function arg(name: string, dflt: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : dflt;
}

const screens = Number(arg('screens', '100'));
const domains = Number(arg('domains', '4'));
const out = resolve(arg('out', 'apps/app'));
const per = Math.ceil(screens / domains);

const lines: string[] = [];
for (let d = 0; d < domains; d++) {
  const dn = `d${String(d).padStart(2, '0')}`;
  lines.push(`domain ${dn} exports=item${d},list${d},create${d}`);
  lines.push(`entity item${d} title:str! done:bool=false qty:int=1 | any`);
  lines.push(`action list${d} op=list entity=item${d} route=/api/${dn}/items method=GET`);
  lines.push(`action create${d} op=create entity=item${d} route=/api/${dn}/items method=POST`);
  const n = d === domains - 1 ? screens - per * (domains - 1) : per;
  for (let s = 0; s < n; s++) {
    const sn = `s${String(s).padStart(3, '0')}`;
    lines.push(`screen ${sn} @/${dn}/${sn} + text "${dn} ${sn}" + list ${dn}.list${d} fields=title,done,qty + form f${sn} action=${dn}.create${d} fields=title:str!,done:bool=false,qty:int=1`);
  }
  lines.push(`ok ${dn}-flow: call ${dn}.create${d} title="${dn}-item" => ${dn}.list${d} has title="${dn}-item" ; view /${dn}/s000 contains "${dn} s000"`);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'app.era'), lines.join('\n') + '\n');
console.log(`generated ${screens} screens across ${domains} domains -> ${join(out, 'app.era')} (${lines.length} ops)`);
