/** @type {import('stylelint').Config} */
const config = {
  extends: ['stylelint-config-standard'],
  rules: {
    'declaration-no-important': true,
    'selector-pseudo-class-disallowed-list': ['has'],
    'selector-max-type': 0,
    'custom-property-pattern': null,
  },
};

export default config;
