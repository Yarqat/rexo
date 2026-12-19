import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type Block,
  type ColumnsBlock,
  designIssues,
  type EmailDesign,
  emptyDesign,
  emptyReplyDesign,
  escapeText,
  htmlToText as htmlToTextDesign,
  newBlock,
  normalizeDesign,
  renderBlockContent,
  renderDesign,
  renderDesignText,
  safeImageSrc,
  safeUrl,
  sanitizeHtml,
  sanitizeStyle,
} from '../../src/campaigns/lib/email-design';
import { IMAGE_EXTENSIONS, imageSize, sniffImage } from '../../src/campaigns/lib/images';
import { htmlToText, merge, renderFor, trackableLinks, withFooter } from '../../src/campaigns/lib/render';

function design(blocks: Block[], style: Partial<EmailDesign['style']> = {}): EmailDesign {
  const base = emptyDesign();
  return { ...base, style: { ...base.style, ...style }, blocks: [...blocks, ...base.blocks] };
}

function block<T extends Block['type']>(type: T, patch: Partial<Extract<Block, { type: T }>> = {}, id = `${type}1`): Extract<Block, { type: T }> {
  return { ...(newBlock(type, id) as Extract<Block, { type: T }>), ...patch };
}

const ctx = { email: 'ana@example.com', name: 'Ana Lima', fields: { company: 'Acme & Co' }, unsubscribeUrl: 'https://mail.example.org/u/1', postalAddress: '1 Example Street', listName: 'News' };

describe('email designer: the three copies of email-design.ts', () => {
  it('are identical', () => {
    const api = path.resolve(__dirname, '../../src/campaigns/lib/email-design.ts');
    const admin = path.resolve(__dirname, '../../../admin/src/components/campaigns/designer/email-design.ts');
    const webmail = path.resolve(__dirname, '../../../webmail/src/components/mail-rules/designer/email-design.ts');
    // The API's Docker build sees only apps/api; the check runs in the repository.
    if (!existsSync(admin)) return;
    expect(readFileSync(admin, 'utf8'), 'copy apps/api/src/campaigns/lib/email-design.ts over the admin copy (or the other way round)').toBe(readFileSync(api, 'utf8'));
    expect(readFileSync(webmail, 'utf8'), 'copy apps/api/src/campaigns/lib/email-design.ts over the webmail copy (or the other way round)').toBe(readFileSync(api, 'utf8'));
  });

  it('come with the same designer in the admin panel and in webmail', () => {
    const admin = path.resolve(__dirname, '../../../admin/src/components/campaigns/designer');
    const webmail = path.resolve(__dirname, '../../../webmail/src/components/mail-rules/designer');
    if (!existsSync(admin)) return;
    // Everything but the campaign-only body editor and index, which use the admin's API client.
    for (const file of ['blocks.ts', 'canvas.tsx', 'designer.tsx', 'fields.tsx', 'inspector.tsx', 'palette.tsx', 'rich-text.tsx', 'starters.ts', 'state.ts']) {
      expect(readFileSync(path.join(webmail, file), 'utf8'), `copy apps/admin/src/components/campaigns/designer/${file} over the webmail copy (or the other way round)`).toBe(
        readFileSync(path.join(admin, file), 'utf8'),
      );
    }
  });
});

describe('email designer: automatic replies (kind "reply")', () => {
  const reply = (blocks: Block[]): EmailDesign => ({ version: 1, style: emptyDesign().style, blocks });

  it('have no footer, keep the signature, and campaigns never get a signature', () => {
    const d = reply([block('heading', { text: 'Away' }), block('signature', { html: '<p>Hana <b>Sato</b></p>' }), block('footer')]);
    const asReply = normalizeDesign(d, { kind: 'reply' });
    expect(asReply.blocks.map((b) => b.type)).toEqual(['heading', 'signature']);
    const asCampaign = normalizeDesign(d);
    expect(asCampaign.blocks.map((b) => b.type)).toEqual(['heading', 'footer']);
    // Normalising again changes nothing.
    expect(normalizeDesign(asReply, { kind: 'reply' })).toEqual(asReply);
  });

  it('render without the unsubscribe link or postal address, and clean the signature', () => {
    const html = renderDesign(reply([block('signature', { html: '<p onclick="x()">Hana</p><script>alert(1)</script><img src="javascript:x">' })]), { kind: 'reply' });
    expect(html).not.toContain('unsubscribe_url');
    expect(html).not.toContain('postal_address');
    expect(html).toContain('Hana');
    expect(html).not.toMatch(/onclick|<script|javascript:/i);
    // A campaign render of the same design still has its footer.
    expect(renderDesign(reply([block('text')]))).toContain('{{ unsubscribe_url }}');
  });

  it('point out an empty signature block', () => {
    expect(designIssues(reply([block('signature', { html: '  ' })])).map((i) => i.message)).toEqual(['The signature block is empty. Insert your signature or remove the block.']);
  });

  it('start with a heading, a few lines and a signature', () => {
    expect(emptyReplyDesign().blocks.map((b) => b.type)).toEqual(['heading', 'text', 'signature']);
  });
});

describe('email designer: renderDesignText', () => {
  it('writes every block as plain text in order, with links after their text', () => {
    const d: EmailDesign = {
      version: 1,
      style: emptyDesign().style,
      blocks: [
        block('heading', { text: 'Out of office' }),
        block('text', { html: '<p>Back on <strong>Monday</strong>.</p><p>Meanwhile see <a href="https://example.com/help">the help pages</a> or <a href="https://example.com">https://example.com</a>.</p><ul><li>One</li><li>Two</li></ul>' }),
        block('image', { src: 'https://example.com/a.png', alt: 'Our logo', link: '' }),
        block('button', { label: 'Write to Omar', url: 'mailto:omar@example.org' }),
        block('divider'),
        block('quote', { text: 'Be kind', cite: 'Someone' }),
        block('signature', { html: '<p>Hana Sato<br>Sales &amp; support</p>' }),
      ],
    };
    expect(renderDesignText(d, { kind: 'reply' })).toBe(
      [
        'Out of office',
        '',
        'Back on Monday.',
        '',
        'Meanwhile see the help pages (https://example.com/help) or https://example.com.',
        '',
        '- One',
        '- Two',
        '',
        'Our logo',
        '',
        'Write to Omar: omar@example.org',
        '',
        '---',
        '',
        '“Be kind”',
        '— Someone',
        '',
        'Hana Sato',
        'Sales & support',
        '',
      ].join('\n'),
    );
  });

  it('turns HTML into text without running or keeping markup', () => {
    expect(htmlToTextDesign('<p>a<script>evil()</script>b</p><style>p{}</style><p>&lt;tag&gt; &#169; &unknown;</p>')).toBe('ab\n\n<tag> © &unknown;');
  });
});

describe('email designer: renderDesign', () => {
  it('makes a complete table-based document with a centred column, a phone media query and no scripts', () => {
    const html = renderDesign(design([block('text')], { contentWidth: 640 }));
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain('width="640"');
    expect(html).toContain('max-width:640px');
    expect(html).toMatch(/@media only screen and \(max-width:672px\)/);
    expect(html).toContain('<!--[if mso]><table role="presentation"');
    expect(html).not.toMatch(/<script|<form|<link|@import|@font-face|<iframe/i);
    // Every table is a layout table.
    const tables = html.match(/<table\b[^>]*>/g) ?? [];
    expect(tables.length).toBeGreaterThan(1);
    for (const t of tables) expect(t).toContain('role="presentation"');
  });

  it('always ends with the footer: postal address and unsubscribe link, so the sender adds no second footer', () => {
    const html = renderDesign({ version: 1, style: emptyDesign().style, blocks: [] });
    expect(html).toContain('{{ postal_address }}');
    expect(html).toContain('href="{{ unsubscribe_url }}"');
    expect(withFooter({ subject: 's', html, text: '' }).html).toBe(html);
  });

  it('renders a heading at its level, aligned and coloured, with line breaks kept', () => {
    const html = renderBlockContent(block('heading', { text: 'Hello\nthere', level: 2, align: 'center', color: '#123456' }), emptyDesign().style, 536);
    expect(html).toMatch(/^<h2 style="[^"]*font-size:23px[^"]*color:#123456;text-align:center">Hello<br>there<\/h2>$/);
  });

  it('renders rich text with inline styles and only the allowed elements', () => {
    const html = renderBlockContent(
      block('text', { html: '<p>One <b>bold</b> <i>it</i> <a href="https://example.com/a?b=1&c=2">link</a></p><div>Two</div><ul><li>x</li></ul><span style="color:red">loose</span>' }),
      emptyDesign().style,
      536,
    );
    expect(html).toContain('<strong style="font-weight:700">bold</strong>');
    expect(html).toContain('<em style="font-style:italic">it</em>');
    expect(html).toContain('href="https://example.com/a?b=1&amp;c=2" target="_blank" style="color:#1f5bff;text-decoration:underline"');
    expect(html).toMatch(/^<p style="margin:0px 0 0;/);
    expect(html).toMatch(/<p style="margin:14px 0 0;[^"]*">Two<\/p>/);
    expect(html).toContain('list-style-type:disc');
    expect(html).toMatch(/<p style="[^"]*">loose<\/p>$/);
    expect(html).not.toContain('color:red');
    expect(html).not.toContain('<span');
  });

  it('renders an image with alt text, a pixel width for Outlook, a fluid width elsewhere, and an optional link', () => {
    const style = emptyDesign().style;
    const html = renderBlockContent(block('image', { src: 'https://cdn.example.com/a.png', alt: 'A "red" door', width: 50, link: 'https://example.com', align: 'center' }), style, 536);
    expect(html).toBe(
      '<a href="https://example.com" target="_blank" style="text-decoration:none"><img src="https://cdn.example.com/a.png" alt="A &quot;red&quot; door" width="268" style="display:block;width:50%;max-width:268px;height:auto;border:0;outline:none;text-decoration:none;margin:0 auto"></a>',
    );
    expect(renderBlockContent(block('image', { src: '' }), style, 536)).toBe('');
    expect(renderBlockContent(block('image', { src: 'javascript:alert(1)' }), style, 536)).toBe('');
    expect(renderBlockContent(block('image', { src: 'https://cdn.example.com/a.png', alt: '' }), style, 536)).toContain('alt=""');
  });

  it('renders a bulletproof button with an Outlook VML fallback and a full-width option', () => {
    const style = emptyDesign().style;
    const html = renderBlockContent(block('button', { label: 'Shop now', url: 'https://shop.example.com', color: '#0b8a52', radius: 4 }), style, 536);
    expect(html).toContain('<!--[if mso]><v:roundrect');
    expect(html).toContain('href="https://shop.example.com"');
    expect(html).toContain('fillcolor="#0b8a52"');
    expect(html).toContain('<!--[if !mso]><!--><a href="https://shop.example.com" target="_blank"');
    expect(html).toContain('border-radius:4px');
    expect(html).toContain('>Shop now</a><!--<![endif]-->');
    const full = renderBlockContent(block('button', { url: 'https://shop.example.com', fullWidth: true }), style, 536);
    expect(full).toContain('width="100%"');
    expect(full).toContain('width:536px;');
    expect(full).toContain('display:block');
    // Without a usable link the button is drawn but is not a link.
    const dead = renderBlockContent(block('button', { url: 'javascript:alert(1)' }), style, 536);
    expect(dead).not.toContain('href=');
    expect(dead).not.toContain('javascript');
  });

  it('renders dividers, spacers, quotes and social links', () => {
    const style = emptyDesign().style;
    expect(renderBlockContent(block('divider', { color: '#dddddd', thickness: 2, width: 60 }), style, 536)).toContain('border-top:2px solid #dddddd');
    expect(renderBlockContent(block('spacer', { height: 40 }), style, 536)).toContain('height="40"');
    const quote = renderBlockContent(block('quote', { text: 'Great <service>', cite: 'Ben' }), style, 536);
    expect(quote).toContain('Great &lt;service&gt;');
    expect(quote).toContain('&mdash; Ben');
    const social = renderBlockContent(
      block('social', {
        links: [
          { network: 'instagram', url: 'https://instagram.example/me' },
          { network: 'email', url: 'hello@example.com' },
          { network: 'x', url: '' },
          { network: 'github', url: 'javascript:alert(1)' },
        ],
      }),
      style,
      536,
    );
    expect(social).toContain('title="Instagram"');
    expect(social).toContain('>IG</a>');
    expect(social).toContain('href="mailto:hello@example.com"');
    expect(social).not.toContain('javascript');
    expect(social).not.toContain('>X<');
    expect(social).not.toContain('<img');
    const text = renderBlockContent(block('social', { look: 'text', links: [{ network: 'linkedin', url: 'https://linkedin.example/x' }] }), style, 536);
    expect(text).toContain('>LinkedIn</a>');
  });

  it('renders two and three columns that stack on phones, with their blocks inside', () => {
    const cols: ColumnsBlock = {
      ...block('columns'),
      columns: [[block('heading', { text: 'Left' }, 'h1')], [block('text', { html: '<p>Right</p>' }, 't1')]],
      layout: 'wide-left',
    };
    const html = renderDesign(design([cols]));
    expect(html).toContain('class="rx-col" width="67%" valign="top" style="width:66.67%');
    expect(html).toContain('class="rx-col rx-col-next" width="33%"');
    expect(html).toContain('.rx-col{display:block !important;width:100% !important');
    expect(html).toContain('>Left</h1>');
    expect(html).toContain('>Right</p>');
    const three = normalizeDesign(design([{ ...cols, columns: [[], [], []] }]));
    expect((three.blocks[0] as ColumnsBlock).columns).toHaveLength(3);
    expect((three.blocks[0] as ColumnsBlock).layout).toBe('equal');
    expect(renderDesign(three)).toContain('width:33.33%');
  });

  it('keeps the picture on top when image and text stack, whichever side it is on', () => {
    const html = renderBlockContent(block('imageText', { src: 'https://cdn.example.com/p.jpg', alt: 'Product', imageSide: 'right' }), emptyDesign().style, 536);
    expect(html).toContain('dir="rtl"');
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf('A short title'));
  });

  it('escapes what people type, but keeps merge fields for the sending code', () => {
    const html = renderDesign(
      design([
        block('heading', { text: '<script>alert(1)</script> Hi {{ first_name | there }}' }),
        block('button', { label: 'Go "now" {{ name }}', url: 'https://example.com/?e={{ email }}' }),
      ]),
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Hi {{ first_name | there }}');
    expect(html).toContain('Go &quot;now&quot; {{ name }}');
    expect(html).toContain('href="https://example.com/?e={{ email }}"');
    // A merge field whose default would break out of the markup is escaped like any text.
    expect(escapeText('{{ name | <b>x</b> }}')).toBe('{{ name | &lt;b&gt;x&lt;/b&gt; }}');
    // Merged per recipient, the values are escaped too.
    const sent = renderFor({ subject: 'x', html, text: '' }, { ...ctx, name: '<b>Ana</b>' });
    expect(sent.html).toContain('Hi &lt;b&gt;Ana&lt;/b&gt;');
    expect(sent.html).toContain('href="https://example.com/?e=ana@example.com"');
    expect(sent.html).toContain('href="https://mail.example.org/u/1"');
    expect(sent.html).toContain('1 Example Street');
    expect(merge('{{ company }}', ctx, 'html')).toBe('Acme &amp; Co');
  });

  it('only allows http, https, mailto, tel and merge-field links', () => {
    expect(safeUrl('https://example.com/x?y=1')).toBe('https://example.com/x?y=1');
    expect(safeUrl('HTTP://example.com')).toBe('HTTP://example.com');
    expect(safeUrl('mailto:hello@example.com')).toBe('mailto:hello@example.com');
    expect(safeUrl('tel:+44-20-1234-5678')).toBe('tel:+44-20-1234-5678');
    expect(safeUrl('{{ unsubscribe_url }}')).toBe('{{ unsubscribe_url }}');
    expect(safeUrl('https://example.com/?r={{ email | none }}')).toBe('https://example.com/?r={{ email | none }}');
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'vbscript:x',
      '//example.com',
      '/relative',
      'example.com',
      'https://',
      'https://exa mple.com',
      'https://example.com/"onmouseover="x',
      '{{ name | x" onclick="y }}',
      '{{ x }}{{ y }}javascript:',
      'mailto:nobody',
      'tel:call-me',
      'https://example.com/\u0000',
    ]) {
      expect(safeUrl(bad), bad).toBe('');
    }
    expect(safeImageSrc('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
    expect(safeImageSrc('{{ avatar }}')).toBe('');
    expect(safeImageSrc('data:image/png;base64,AAAA')).toBe('');
  });

  it('cleans the HTML block on the server: no scripts, handlers, frames, forms, unsafe links or styles', () => {
    const dirty = [
      '<p onclick="x()" style="color:#333;background:url(https://t.example/p.gif);position:fixed">Hi</p>',
      '<script>alert(1)</script><style>p{}</style><iframe src="https://e.example"></iframe>',
      '<a href="javascript:alert(1)">bad</a><a href="https://ok.example" onmouseover="x">good</a>',
      '<img src="https://img.example/a.png" onerror="x()"><img src="javascript:x">',
      '<form action="https://e.example"><input name="q"><button>Go</button></form>',
      '<table><tr><td width="50%" bgcolor="#eeeeee">cell',
      '<!-- comment --><svg><script>alert(2)</script></svg><math><mi>x</mi></math>',
      '<div style="width:expression(alert(1));color:&#114;ed">e</div><p style="font-family:\'Helvetica Neue\', Arial">f</p>',
      '<object data="x"></object><embed src="x"><meta http-equiv="refresh" content="0"><link rel="stylesheet" href="x">',
      'a < b and c > d & e',
    ].join('');
    const html = renderBlockContent(block('html', { html: dirty }), emptyDesign().style, 536);
    expect(html).not.toMatch(/<script|<style|<iframe|<form|<input|<button|<svg|<math|<object|<embed|<meta|<link|<!--/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/javascript|expression|url\(|position:/i);
    expect(html).toContain('<p style="color:#333">Hi</p>');
    expect(html).toContain('<a href="https://ok.example">good</a>');
    expect(html).toContain('<a>bad</a>');
    expect(html).toContain('<img src="https://img.example/a.png" alt="">');
    expect(html).toContain('<img alt="">');
    expect(html).toMatch(/<td width="50%" bgcolor="#eeeeee">cell.*<\/td><\/tr><\/table><\/div>$/);
    expect(html).toContain('<div>e</div>');
    expect(html).toContain("font-family:'Helvetica Neue', Arial");
    expect(html).toContain('a &lt; b and c &gt; d &amp; e');
    expect(sanitizeStyle('color:red;behavior:url(x);margin:0 auto;-moz-binding:x;font-size:14px')).toBe('color:red;margin:0 auto;font-size:14px');
    expect(sanitizeStyle('color:rgb(1, 2, 3);width:calc(100% - 2px)')).toBe('color:rgb(1, 2, 3)');
  });

  it('balances rich text so a fragment cannot break the layout around it', () => {
    expect(sanitizeHtml('<p><strong>open', 'inline')).toBe('<p><strong>open</strong></p>');
    expect(sanitizeHtml('</p></td></table>text', 'inline')).toBe('<p>text</p>');
    expect(sanitizeHtml('<li>loose</li><ol><li>a<li>b</ol>', 'inline')).toBe('<p>loose</p><ol><li>a</li><li>b</li></ol>');
    expect(sanitizeHtml('<table><tr><td>x', 'block')).toBe('<table><tr><td>x</td></tr></table>');
  });

  it('works with the sending code unchanged: one plain-text copy of each button, tracked links, merge fields', () => {
    const html = renderDesign(design([block('heading', { text: 'News' }), block('button', { label: 'Read it', url: 'https://example.com/read' })], { preheader: 'This month' }));
    expect(trackableLinks(html)).toEqual(['https://example.com/read']);
    const text = htmlToText(html);
    expect(text.match(/Read it/g)).toHaveLength(1);
    expect(text).toContain('Read it (https://example.com/read)');
    expect(text).toContain('News');
    expect(text).not.toMatch(/rx-col|@media|<|mso/);
    const sent = renderFor(
      { subject: 'x', html, text: '' },
      { ...ctx, clickUrls: ['https://mail.example.org/c/t/0'] },
      { links: ['https://example.com/read'], openPixelUrl: 'https://mail.example.org/o/1.gif' },
    );
    // Both the button and its Outlook copy go through the tracked address.
    expect(sent.html).toContain('<a href="https://mail.example.org/c/t/0" target="_blank"');
    expect(sent.html).toContain('<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="https://mail.example.org/c/t/0"');
    expect(sent.html).not.toContain('https://example.com/read"');
    expect(sent.html.match(/Unsubscribe/g)).toHaveLength(1);
    expect(sent.html).toContain('<img src="https://mail.example.org/o/1.gif"');
    expect(sent.html.indexOf('o/1.gif')).toBeLessThan(sent.html.indexOf('</body>'));
  });

  it('turns any JSON into a valid design, with exactly one footer at the end and unique ids', () => {
    const messy = {
      version: 7,
      style: { contentWidth: 9000, fontFamily: 'Comic Sans', textColor: 'red', linkColor: '#ABC', padding: -4, preheader: 'a\nb' },
      blocks: [
        { type: 'footer', id: 'f', unsubscribeLabel: 'Leave' },
        { type: 'heading', id: 'same', text: 'A', level: 9 },
        { type: 'heading', id: 'same', text: 'B' },
        { type: 'script', id: 'x' },
        'nonsense',
        { type: 'columns', columns: [[{ type: 'columns' }, { type: 'footer' }, { type: 'text', html: 'x' }]] },
        { type: 'footer', id: 'f2' },
      ],
    };
    const clean = normalizeDesign(messy);
    expect(clean.version).toBe(1);
    expect(clean.style.contentWidth).toBe(720);
    expect(clean.style.fontFamily).toBe('system');
    expect(clean.style.textColor).toBe('#1f2937');
    expect(clean.style.linkColor).toBe('#aabbcc');
    expect(clean.style.padding).toBe(0);
    expect(clean.style.preheader).toBe('a b');
    expect(clean.blocks.map((b) => b.type)).toEqual(['heading', 'heading', 'columns', 'footer']);
    expect(new Set(clean.blocks.map((b) => b.id)).size).toBe(4);
    expect(clean.blocks[0]).toMatchObject({ level: 1 });
    const cols = clean.blocks[2] as ColumnsBlock;
    expect(cols.columns).toHaveLength(2);
    expect(cols.columns[0]?.map((b) => b.type)).toEqual(['text']);
    expect(clean.blocks[3]).toMatchObject({ type: 'footer', id: 'f', unsubscribeLabel: 'Leave' });
    expect(normalizeDesign(clean)).toEqual(clean);
    expect(normalizeDesign(null).blocks.map((b) => b.type)).toEqual(['footer']);
  });

  it('lists what is worth fixing before sending', () => {
    const issues = designIssues(design([block('image', { src: 'https://cdn.example.com/a.png' }), block('button', { label: 'Go', url: '' })]));
    expect(issues.map((i) => i.message)).toEqual(['An image has no alt text for people who cannot see it.', 'The button "Go" has no link.']);
  });
});

describe('campaign images', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000280000001e00806000000', 'hex');
  const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x20, 0x00, 0x10, 0x00])]);
  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108012c019003012200021101031101', 'hex');
  const webp = Buffer.concat([Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8X', 'latin1'), Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 0x3f, 0x01, 0x00, 0xc7, 0x00, 0x00])]);

  it('tells the type from the first bytes, not the name or the declared type', () => {
    expect(sniffImage(png)).toBe('image/png');
    expect(sniffImage(gif)).toBe('image/gif');
    expect(sniffImage(jpeg)).toBe('image/jpeg');
    expect(sniffImage(webp)).toBe('image/webp');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('<html><script>x</script>'))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
    expect(IMAGE_EXTENSIONS['image/jpeg']).toBe('jpg');
  });

  it('reads the size in pixels from the header', () => {
    expect(imageSize(png, 'image/png')).toEqual({ width: 640, height: 480 });
    expect(imageSize(gif, 'image/gif')).toEqual({ width: 32, height: 16 });
    expect(imageSize(jpeg, 'image/jpeg')).toEqual({ width: 400, height: 300 });
    expect(imageSize(webp, 'image/webp')).toEqual({ width: 320, height: 200 });
    expect(imageSize(Buffer.from('ffd8ff', 'hex'), 'image/jpeg')).toBeNull();
  });
});
