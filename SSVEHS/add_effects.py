import os

css_path = r"d:\A_soft_solution's_Project\SSVEHS\SSVEHS\ssvehs.com\assets\css\premium-saas.css"

effects = """
/* ----- NEW SAAS EFFECTS & GRADIENTS ----- */
/* Gradient Text for Main Header */
.school_header h1 {
  background: linear-gradient(90deg, var(--primary), var(--accent)) !important;
  -webkit-background-clip: text !important;
  -webkit-text-fill-color: transparent !important;
  display: inline-block !important;
}

/* Enhanced Gradient Buttons with Ripple/Pulse */
.btn-primary {
  background: linear-gradient(135deg, var(--primary) 0%, var(--primary-hover) 100%) !important;
  border: none !important;
  color: white !important;
  box-shadow: 0 4px 15px rgba(99, 91, 255, 0.4) !important;
  transition: all 0.3s ease !important;
  position: relative;
  overflow: hidden;
}

.btn-primary:hover {
  transform: translateY(-2px) scale(1.02) !important;
  box-shadow: 0 8px 25px rgba(99, 91, 255, 0.6) !important;
}

/* Card Hover Enhancements */
.white-sec:hover {
  box-shadow: 0 20px 40px rgba(0, 0, 0, 0.08) !important;
  border-color: rgba(99, 91, 255, 0.2) !important;
}

.team-item {
  position: relative;
  overflow: hidden;
}
.team-item::after {
  content: '';
  position: absolute;
  top: 0; left: 0; width: 100%; height: 100%;
  box-shadow: inset 0 0 0 2px transparent;
  transition: box-shadow 0.3s ease;
  pointer-events: none;
  border-radius: var(--border-radius);
}
.team-item:hover::after {
  box-shadow: inset 0 0 0 2px var(--primary);
}

/* Subtle Navbar Glassmorphism Enhancement */
.navbar-custom, .bg-light-blue, .bg-dark-blue {
  background: rgba(255, 255, 255, 0.85) !important;
  backdrop-filter: blur(16px) !important;
  -webkit-backdrop-filter: blur(16px) !important;
}
"""

with open(css_path, "a", encoding="utf-8") as f:
    f.write(effects)
print("Appended effects to premium-saas.css")
