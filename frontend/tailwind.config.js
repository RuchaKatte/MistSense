/** @type {import('tailwindcss').Config} */
// MistSense design tokens: matte instrument panel, one signal colour.
// Amber is reserved for fog warnings and the report action. No gradients,
// no glows, hairline dividers instead of stacked cards.
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#0a0b0d",
        panel: "#101216",
        line: "#22262f",
        paper: "#eceef1",
        muted: "#8b93a1",
        signal: "#f2a81d",
      },
    },
  },
  plugins: [],
};
