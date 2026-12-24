import os
import glob
import re

target_dir = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\ssvehs.com"
html_files = glob.glob(os.path.join(target_dir, "*.html"))

for file_path in html_files:
    with open(file_path, "r", encoding="utf-8") as f:
        html = f.read()

    # 1. Strip the absolute domain
    html = html.replace("https://ssvehs.com/", "")

    # 2. Fix extensionless root links e.g. href="/about" -> href="about.html"
    def replacer(match):
        link = match.group(1)
        if link == "/":
            return 'href="index.html"'
        elif "." not in link.split("/")[-1]:
            # No extension, probably a page
            return f'href="{link.lstrip("/")}.html"'
        else:
            # Has extension (e.g. .png)
            return f'href="{link.lstrip("/")}"'

    html = re.sub(r'href="(/[^"]*)"', replacer, html)
    
    # 3. Inject premium-saas.css safely
    if "premium-saas.css" not in html:
        injection = '\n    <link rel="stylesheet" href="assets/css/premium-saas.css">\n</head>'
        html = html.replace("</head>", injection)
        
    with open(file_path, "w", encoding="utf-8") as f:
        f.write(html)
print("Fixed links and injected premium-saas.css!")
