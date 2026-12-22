/**
 * Lets plain Node run our TypeScript sources (tests and build scripts).
 *
 * Node 24 can already strip types from .ts files, but it insists on a file
 * extension in every import. Our sources leave it out (`from './money'`)
 * because Forge's bundler needs it that way. This hook fills the gap: when a
 * relative import in OUR code has no extension, it adds ".ts". Packages in
 * node_modules are left alone.
 *
 * Usage: node --import ./scripts/ts-resolve.js <file>
 */
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
    // List real extensions: "./schema.mysql" has a dot in its name but no extension.
    const hasExtension = /\.(?:[cm]?[jt]s|tsx|json|node)$/.test(specifier);
    const isOurs = !context.parentURL?.includes('/node_modules/');
    return nextResolve(isRelative && isOurs && !hasExtension ? `${specifier}.ts` : specifier, context);
  },
});
