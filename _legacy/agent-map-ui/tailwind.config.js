/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        vscode: {
          dark: '#1e1e1e',
          sidebar: '#252526',
          panel: '#3c3c3c',
          tab: '#2d2d2d',
          blue: '#007acc',
          green: '#4ec9b0',
          red: '#f48771',
          yellow: '#dcdcaa',
          purple: '#c586c0',
          cyan: '#9cdcfe',
        },
      },
      animation: {
        'pulse': 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['Consolas', 'Monaco', 'Courier New', 'monospace'],
      },
    },
  },
  plugins: [],
}
