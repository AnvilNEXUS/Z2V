# POPZINE #01: ORDER #404 — THE METRO SWAP (ZERO-LMS HTML5)

Static, zero-backend interactive comic-zine EFL activity for Vietnamese learners ages 11–13 (CEFR A1 & A2).

## Quick Classroom Deployment (Zero Accounts, Zero Server)
1. Upload this entire folder to **GitHub Pages**, **Netlify Drop**, or **Cloudflare Pages** (or open `popzine-01-order-404-standalone.html` offline on any device).
2. Generate two classroom QR codes pointing to your hosted URL:
   - **A1 Class (Full 25–30 min):** `https://your-url/?lens=a1&pace=full`
   - **A1 Class (Express 18–20 min):** `https://your-url/?lens=a1&pace=express`
   - **A2 Class (Full 25–30 min):** `https://your-url/?lens=a2&pace=full`
   - **A2 Class (Express 18–20 min):** `https://your-url/?lens=a2&pace=express`

## Optional Custom Voice Recordings
By default, the engine automatically uses the browser's built-in English Web Speech TTS so Activity 2 and Activity 5 work immediately out-of-the-box. When ready to drop in recorded `.mp3` clips, place them into `assets/audio/` using the exact filenames listed in `cartridge-404.json`:
- `act2-clip1-cashier.mp3`, `act2-clip2-grab.mp3`, `act2-clip3-leo.mp3`
- `act5-model1-tuan.mp3`, `act5-model2-khanh.mp3`, `act5-model3-evans.mp3`
