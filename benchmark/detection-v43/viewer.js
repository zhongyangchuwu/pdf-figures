// Plain script: the evidence directory must work over file:// without a server.
const paper = document.querySelector('#paper');
const inspectors = document.querySelectorAll('.inspector');
function switchPaper() {
  for (const el of inspectors) el.hidden = el.dataset.paper !== paper.value;
}
paper.addEventListener('change', switchPaper);
switchPaper();

for (const panel of inspectors) {
  const page = panel.querySelector('.page');
  const equation = panel.querySelector('.equation');
  const frames = panel.querySelectorAll('.frame');
  const previews = panel.querySelectorAll('.preview');
  const outlines = panel.querySelectorAll('.mark');
  const showPage = number => {
    page.value = number;
    for (const frame of frames) frame.hidden = frame.dataset.page !== page.value;
  };
  const showEquation = id => {
    equation.value = id;
    for (const preview of previews) preview.hidden = preview.dataset.id !== id;
    for (const mark of outlines) mark.classList.toggle('active', mark.dataset.id === id);
  };
  function reveal(id) {
    showEquation(id);
    showPage(equation.selectedOptions[0].dataset.page);
  }
  page.addEventListener('change', () => {
    showPage(page.value);
    showEquation(panel.querySelector('.frame:not([hidden]) .mark').dataset.id);
  });
  equation.addEventListener('change', () => reveal(equation.value));
  for (const mark of outlines) {
    const preview = () => showEquation(mark.dataset.id);
    mark.addEventListener('pointerenter', preview);
    mark.addEventListener('focus', preview);
    mark.addEventListener('click', preview);
  }
  for (const button of panel.querySelectorAll('.locate')) {
    button.addEventListener('click', () => {
      showPage(button.dataset.page);
      const target = panel.querySelector(`.frame:not([hidden]) [data-token="${button.dataset.token}"]`);
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    });
  }
  reveal(equation.value);
}
