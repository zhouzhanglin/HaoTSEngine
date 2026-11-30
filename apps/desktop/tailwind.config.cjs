/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/**/*.{html,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#0A0E14',
          900: '#111821',
          850: '#161F2B',
          800: '#1B2532',
          700: '#243040',
        },
        accent: {
          cyan: '#22D3EE',
          violet: '#8B5CF6',
          indigo: '#6366F1',
        },
        ok: '#22C55E',
        warn: '#F59E0B',
        danger: '#EF4444',
      },
      fontFamily: {
        sans: ['PingFang SC', 'Noto Sans SC', 'system-ui', 'sans-serif'],
        mono: ['SFMono-Regular', 'JetBrains Mono', 'Menlo', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 0 1px rgba(34, 211, 238, 0.28), 0 18px 50px -18px rgba(34, 211, 238, 0.35)',
        panel: '0 20px 60px -30px rgba(0, 0, 0, 0.9)',
      },
      backgroundImage: {
        'accent-gradient': 'linear-gradient(120deg, #22D3EE 0%, #6366F1 52%, #8B5CF6 100%)',
        'card-sheen':
          'radial-gradient(120% 120% at 0% 0%, rgba(34, 211, 238, 0.16) 0%, rgba(139, 92, 246, 0.08) 42%, transparent 70%)',
      },
      keyframes: {
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
      },
      animation: {
        'fade-up': 'fade-up 180ms ease-out both',
        shimmer: 'shimmer 2.4s linear infinite',
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
};
