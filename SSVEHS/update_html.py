import os
import glob
from bs4 import BeautifulSoup

directory = "ssvehs.com"

# Find all HTML files
html_files = glob.glob(os.path.join(directory, "*.html"))

for file_path in html_files:
    print(f"Processing {file_path}...")
    with open(file_path, "r", encoding="utf-8") as f:
        html_content = f.read()
    
    soup = BeautifulSoup(html_content, "html.parser")
    
    # 1. Update CSS Links
    css_links = soup.find_all("link", rel="stylesheet")
    for link in css_links:
        href = link.get("href", "")
        if "assets/css/style" in href and href.endswith(".css") or ("?" in href and ".css?" in href and "assets/css/style" in href):
            # We found the cache-busted style CSS. Update it.
            link["href"] = "assets/css/premium-saas.css"
    
    # 2. Add Google Font (Inter) if not present
    head = soup.find("head")
    if head:
        font_present = any("family=Inter" in str(link) for link in soup.find_all("link"))
        if not font_present:
            new_link = soup.new_tag("link", rel="stylesheet", href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap")
            head.append(new_link)
            
    # 3. Merge Navbars
    top_nav = soup.find("nav", class_="bg-light-blue")
    main_nav = soup.find("nav", class_="bg-dark-blue")
    
    if top_nav and main_nav:
        # Extract logo and text from top_nav
        brand_container = top_nav.find("div", class_="navbar-brand")
        
        # Prepare the main nav
        main_nav["class"] = "navbar navbar-expand-lg navbar-custom"
        
        # Inject brand container into the empty navbar-brand of main nav
        main_brand = main_nav.find("a", class_="navbar-brand")
        if main_brand and brand_container:
            main_brand.clear()
            # Clean up the brand container styles
            img = brand_container.find("img")
            if img:
                del img["style"]
            main_brand.append(brand_container)
            
        # Remove the top_nav completely
        top_nav.decompose()
        
    elif main_nav:
        # Just in case only main nav exists
        main_nav["class"] = "navbar navbar-expand-lg navbar-custom"
        
    # 4. Clean up Footer
    footer = soup.find("div", class_=lambda c: c and "bg-dark-blue" in c and "text-white" in c and "mt-5" in c)
    if footer:
        classes = footer["class"]
        if "bg-dark-blue" in classes: classes.remove("bg-dark-blue")
        if "text-white" in classes: classes.remove("text-white")
        footer["class"] = classes
        
    # Write back the modified HTML
    with open(file_path, "w", encoding="utf-8") as f:
        f.write(str(soup))
        
print("All HTML files processed successfully.")
