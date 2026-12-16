/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './index.html',
    './App.tsx',
    './index.tsx',
    './components/**/*.{ts,tsx,js,jsx}',
    './pages/**/*.{ts,tsx,js,jsx}',
    './context/**/*.{ts,tsx,js,jsx}',
    './utils/**/*.{ts,tsx,js,jsx}',
    './lib/**/*.{ts,tsx,js,jsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Ubuntu', 'sans-serif'],
        mono: ['Ubuntu', 'sans-serif'],
        serif: ['Ubuntu', 'sans-serif'],
      },
      fontSize: {
        xs: ['13px', '18px'],
        sm: ['14px', '20px'],
        base: ['15px', '22px'],
      },
      colors: {
        primary: {
          DEFAULT: 'rgb(var(--color-primary-rgb, 67 56 202) / <alpha-value>)',
          dark: 'rgb(var(--color-primary-dark-rgb, 55 48 163) / <alpha-value>)',
          light: 'rgb(var(--color-primary-light-rgb, 224 231 255) / <alpha-value>)',
        },
        link: 'rgb(var(--color-primary-rgb, 67 56 202) / <alpha-value>)',
        slate: {
          50: '#f9f9f9',
          100: '#F1F5F9',
          200: '#E2E8F0',
          300: '#CBD5E1',
          400: '#94A3B8',
          500: '#64748B',
          600: '#475569',
          700: '#334155',
          800: '#1E293B',
          900: '#0F172A',
          950: '#020617',
        },
      },
      borderRadius: {
        none: '0',
        sm: '1px',
        md: '2px',
        lg: '4px',
        xl: '6px',
      },
    },
  },
  plugins: [],
};
