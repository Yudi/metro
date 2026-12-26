import assert from "node:assert/strict";
import { test } from "node:test";
import { ESLint } from "eslint";

async function errors(path, code) {
  const project = path.split("/src/")[0];
  const eslint = new ESLint({ overrideConfigFile: project + "/eslint.config.mjs" });
  const [result] = await eslint.lintText(code, { filePath: path });
  assert.equal(result.fatalErrorCount, 0, JSON.stringify(result.messages));
  return result.messages.filter((item) => item.severity === 2).map((item) => item.ruleId);
}

test("public code rejects private imports and explicit any", async () => {
  const rules = await errors("apps/metro-backend/src/probe.ts", `
    import { client } from "../../../private/metro-core-private/src/client";
    export const value: any = client;
  `);
  assert.ok(rules.includes("no-restricted-imports"));
  assert.ok(rules.includes("@typescript-eslint/no-explicit-any"));
});

for (const project of ["apps/metro-frontend", "apps/metro-frontend-lite", "libs/shared/lite-ui"]) {
  test(`${project} checks inline templates and component metadata`, async () => {
    const rules = await errors(`${project}/src/probe.component.ts`, `
      @Component({standalone: true, template: '<img src="a.png" alt="" [ngClass]="classes" [ngStyle]="styles">'})
      export class ProbeComponent {
        @Input() value = "";
        @Output() changed = new EventEmitter();
      }
    `);
    assert.ok(rules.includes("@angular-eslint/prefer-signals"));
    assert.ok(rules.includes("@angular-eslint/prefer-output-emitter-ref"));
    assert.ok(rules.includes("@angular-eslint/template/prefer-class-binding"));
    assert.ok(rules.includes("@angular-eslint/template/prefer-style-binding"));
    assert.equal(rules.filter((id) => id === "no-restricted-syntax").length, 2);
  });
}

test("feature routes are lazy and the fallback may be eager", async () => {
  const file = "apps/metro-frontend/src/app/probe.routes.ts";
  const rules = await errors(file, "export const routes = [{ path: 'mapa', component: MapPage }];");
  assert.ok(rules.includes("no-restricted-syntax"));
  assert.deepEqual(await errors(file, `
    export const routes = [
      { path: 'mapa', loadComponent: () => import('./map') },
      { path: '**', component: MissingPage },
    ];
  `), []);
});

test("external templates allow optimized assets and dynamic previews", async () => {
  const file = "apps/metro-frontend/src/app/probe.component.html";
  assert.deepEqual(await errors(file, '<img alt="" ngSrc="a.png"><img alt="" [src]="preview">'), []);
  assert.ok((await errors(file, '<img alt="" src="a.png">')).includes("no-restricted-syntax"));
});
