import os
import glob
import shutil

backup_dir = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\hts-cache\extracted\https_\ssvehs.com"
target_dir = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\ssvehs.com"

html_files = glob.glob(os.path.join(target_dir, "*.html"))

for target_file in html_files:
    basename = os.path.basename(target_file)
    name_no_ext = os.path.splitext(basename)[0]
    
    candidates = [
        name_no_ext,
        name_no_ext + ".php",
        basename
    ]
    
    restored = False
    for cand in candidates:
        backup_file = os.path.join(backup_dir, cand)
        if os.path.exists(backup_file) and os.path.isfile(backup_file):
            shutil.copy2(backup_file, target_file)
            print(f"Restored {basename} from {cand}")
            restored = True
            break
            
    if not restored:
        print(f"COULD NOT RESTORE {basename}")
