import esbuild from 'esbuild';
import process from 'process';
import builtins from 'builtin-modules';

const production = process.argv.includes('production') || process.env.NODE_ENV === 'production';

const context = await esbuild.context({
  banner: { js: '/* Hierarchical Knowledge Network - generated bundle */' },
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: [
    'obsidian', 'electron', '@codemirror/autocomplete', '@codemirror/collab',
    '@codemirror/commands', '@codemirror/language', '@codemirror/lint',
    '@codemirror/search', '@codemirror/state', '@codemirror/view',
    ...builtins
  ],
  format: 'cjs',
  target: 'es2018',
  logLevel: 'info',
  sourcemap: production ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js',
  minify: production,
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
