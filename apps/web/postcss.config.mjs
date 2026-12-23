// Tailwind v4 : un seul greffon PostCSS, pas de `tailwind.config.js`.
// La configuration du thème est dans `app/globals.css` (@theme).
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};

export default config;
