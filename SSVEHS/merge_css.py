import os

original_css_path = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\hts-cache\extracted\https_\ssvehs.com\assets\css\style.css_1784232478"
premium_css_path = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\ssvehs.com\assets\css\premium-saas.css"

with open(original_css_path, "r", encoding="utf-8", errors="ignore") as f1:
    original = f1.read()

with open(premium_css_path, "r", encoding="utf-8", errors="ignore") as f2:
    premium = f2.read()

with open(premium_css_path, "w", encoding="utf-8") as f_out:
    f_out.write(original + "\n\n/* ----- PREMIUM SAAS OVERRIDES ----- */\n\n" + premium)
    
print("Merged CSS successfully!")
