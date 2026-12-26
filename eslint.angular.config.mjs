import nx from "@nx/eslint-plugin";

const standalone = {
  selector: "Decorator > CallExpression[callee.name=/^(Component|Directive|Pipe)$/] > ObjectExpression > Property[key.name='standalone']",
  message: "Standalone is the default. Omit the standalone property.",
};
const modules = {
  selector: "Decorator > CallExpression[callee.name='NgModule']",
  message: "Use standalone declarations.",
};

export default [
  ...nx.configs["flat/angular"],
  ...nx.configs["flat/angular-template"],
  {
    files: ["**/*.ts"],
    rules: {
      "@angular-eslint/prefer-signals": ["error", {
        preferQuerySignals: false,
        preferReadonlySignalProperties: false,
      }],
      "@angular-eslint/prefer-output-emitter-ref": "error",
      "no-restricted-syntax": ["error", standalone, modules],
    },
  },
  {
    files: ["**/*.routes.ts"],
    rules: {
      "no-restricted-syntax": ["error", standalone, modules, {
        selector: "ObjectExpression:has(> Property[key.name='path']:not([value.value='**'])) > Property[key.name='component']",
        message: "Load feature routes with loadComponent or loadChildren.",
      }],
    },
  },
  {
    files: ["**/*.html"],
    rules: {
      "@angular-eslint/template/prefer-class-binding": "error",
      "@angular-eslint/template/prefer-style-binding": "error",
      "@angular-eslint/template/prefer-control-flow": "error",
      "no-restricted-syntax": ["error", {
        selector: "Element[name='img'] > TextAttribute[name='src']",
        message: "Use ngSrc for static images.",
      }],
    },
  },
];
