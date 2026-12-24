import os
import re

file_path = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\ssvehs.com\index.html"

with open(file_path, "r", encoding="utf-8") as f:
    html = f.read()

# Inject AOS CSS
if "aos.css" not in html:
    html = html.replace("</head>", '    <link href="https://unpkg.com/aos@2.3.1/dist/aos.css" rel="stylesheet">\n</head>')

# Inject AOS JS
if "aos.js" not in html:
    aos_js_str = '''
    <script src="https://unpkg.com/aos@2.3.1/dist/aos.js"></script>
    <script>
      AOS.init({
        duration: 800,
        easing: 'ease-in-out',
        once: true,
        offset: 50
      });
    </script>
</body>'''
    html = html.replace("</body>", aos_js_str)

# Inject animations to sections
html = html.replace('class="white-sec"', 'class="white-sec" data-aos="fade-up"')
html = html.replace('class="team-item', 'class="team-item" data-aos="zoom-in" data-aos-delay="100"')
html = html.replace('class="school_header"', 'class="school_header" data-aos="fade-right"')
html = html.replace('class="navbar navbar-expand-lg', 'class="navbar navbar-expand-lg" data-aos="fade-down"')

with open(file_path, "w", encoding="utf-8") as f:
    f.write(html)
print("Added AOS animations to index.html")
