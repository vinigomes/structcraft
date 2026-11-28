import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface PackageJson {
  name: string;
  version: string;
}

// Funciona tanto rodando o fonte (core/) quanto o build (dist/core/).
function loadPackageJson(): PackageJson {
  for (const candidate of ['../package.json', '../../package.json']) {
    try {
      const pkg = require(candidate) as Partial<PackageJson>;
      if (pkg.name === 'structcraft' && typeof pkg.version === 'string') {
        return { name: pkg.name, version: pkg.version };
      }
    } catch {
      // tenta o próximo caminho
    }
  }
  throw new Error('package.json do structcraft não encontrado');
}

const pkg = loadPackageJson();

export const TOOL_NAME = pkg.name;
export const TOOL_VERSION = pkg.version;
