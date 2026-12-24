import zipfile
import os

zip_path = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\hts-cache\new.zip"
extract_path = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\hts-cache\extracted"

os.makedirs(extract_path, exist_ok=True)
with zipfile.ZipFile(zip_path, 'r') as zip_ref:
    zip_ref.extractall(extract_path)
print("Extracted successfully.")
