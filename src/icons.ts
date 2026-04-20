import { LabIcon } from '@jupyterlab/ui-components';

const microPythonGlyphSvg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path
    fill="currentColor"
    fill-rule="evenodd"
    d="M8 6H24V58H8V6ZM40 6H56V58H40V6ZM24 34H40V58H24V34ZM30 12H34V34H30V12ZM48 44H54V52H48V44Z"
  />
</svg>
`;

export const microPythonIcon = new LabIcon({
  name: 'jupyterlab-micropython:logo',
  svgstr: microPythonGlyphSvg
});