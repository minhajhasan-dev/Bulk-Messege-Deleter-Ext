import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx,js,jsx}'],
  theme: {
    extend: {
      colors: {
        paper: '#F6F7F9', // panel background
        ink: '#18202B', // primary text
        muted: '#5E6A78', // secondary text (5:1 on paper)
        line: '#E3E7ED', // hairlines and input borders
        pine: { DEFAULT: '#1F6F5C', dark: '#185A4A', soft: '#E7F1EE' }, // actions, selection
        rasp: { DEFAULT: '#B4234A', soft: '#FBEAEF' }, // the match count, destructive scope
      },
      fontFamily: {
        sans: [
          'ui-sans-serif',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI Variable Text"',
          '"Segoe UI"',
          'Roboto',
          '"Helvetica Neue"',
          'Arial',
          'sans-serif',
        ],
      },
    },
  },
  plugins: [],
} satisfies Config;
