import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Select } from '../../src/components/Select';
import '../../src/styles.css';
import '../../src/controls.css';

function Fixture() {
  const [options, setOptions] = useState(['a', 'b', 'c']);
  const [value, setValue] = useState('a');
  const [disabled, setDisabled] = useState(false);
  Object.assign(window, { changeOptions: setOptions, disableSelect: () => setDisabled(true) });
  return <><button>앞 버튼</button><Select label="동적 목록" value={value} onChange={setValue} disabled={disabled}
    options={options.map(value => ({ value, label: value }))} /><button>다음 버튼</button><output>{value}</output></>;
}
createRoot(document.getElementById('fixture')!).render(<Fixture />);
