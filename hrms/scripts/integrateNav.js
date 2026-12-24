const fs = require('fs');
const path = require('path');

const siteDir = path.resolve(__dirname, '..', '..', 'SSVEHS', 'ssvehs.com');
const files = fs.readdirSync(siteDir).filter((f) => f.endsWith('.html'));

const targetSnippet = '<div id="google_translate_element"></div>';
const navLinkHtml = '<li class="nav-item"><a class="nav-link fw-semibold" href="/employee/login" style="color:#635bff !important;"><i class="fa fa-user-shield me-1"></i>Staff Login</a></li>\n                ';

let updated = 0;
for (const file of files) {
  const fullPath = path.join(siteDir, file);
  let content = fs.readFileSync(fullPath, 'utf8');
  if (content.includes('/employee/login')) continue;
  const idx = content.indexOf(targetSnippet);
  if (idx === -1) continue;

  // Insert right before the <li class="nav-item"> wrapping google_translate_element
  const liStart = content.lastIndexOf('<li class="nav-item">', idx);
  if (liStart !== -1) {
    content = content.slice(0, liStart) + navLinkHtml + content.slice(liStart);
    fs.writeFileSync(fullPath, content, 'utf8');
    updated++;
  }
}

console.log(`Integrated Staff Login link into ${updated} HTML pages.`);
