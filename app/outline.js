// The list of all chapters at the foot of the home page. tools/pages.mjs puts the same text in the page file, for readers without JavaScript.
import { chapters, parts } from '../curriculum/curriculum.js';
import { address, BASE } from './routes.js';

export const SOURCE = 'https://github.com/Sanoy24/system-design-academy-site';
const esc = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

export const outline = (base = BASE) => `<section class="outline" aria-labelledby="outline-title">
<h2 id="outline-title">A free system design course, in order</h2>
<p>System design is deciding which parts a system has, how they talk to each other, and what happens when one of them fails. The course has ${chapters.length} chapters in ${parts.length} parts. It starts with one server, goes through networking, databases, caching and messaging to consensus, then puts it all to work in complete designs and interview practice.</p>
<p>There is no account and nothing to pay. Chapters come with simulations, programs you can run, exercises and a quiz. The <a href="${SOURCE}">source is on GitHub</a>, and corrections are welcome.</p>
<div class="outline-parts">${parts.map((p, i) => `<div><h3><span class="num">${i + 1}</span> ${esc(p.title)}</h3><ul class="plain">${p.chapters.map(c => `<li><a href="${address(c.slug, base)}"${c.done ? '' : ' class="later"'}>${esc(c.title)}</a></li>`).join('')}</ul></div>`).join('')}</div>
${chapters.some(c => !c.done) ? '<p class="aside">Grey chapters are not written yet. They open an outline of what they will cover.</p>' : ''}
<p class="aside">Visits are counted without cookies. You can <a href="${address('progress', base)}">see what is counted, or opt out</a>.</p>
</section>`;
