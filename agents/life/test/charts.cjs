const test = require('node:test');
const assert = require('node:assert/strict');

test('isolated worker renders matplotlib, seaborn and Plotly', async t => {
  require('./helpers/python.cjs')(t);
  const code = `
from io import BytesIO
import matplotlib.pyplot as plt
import seaborn as sns
import plotly.graph_objects as go
def render():
    buf = BytesIO()
    plt.savefig(buf, format='png')
    plt.close()
    return buf.getvalue().startswith(b'\\x89PNG')
plt.plot([1,2])
plain = render()
sns.lineplot(x=[1,2], y=[2,4])
styled = render()
html = go.Figure(go.Bar(y=[1,2])).to_html(include_plotlyjs=False)
result = [plain, styled, "Plotly.newPlot" in html]
`;
  const res = await fetch('https://synthetic.invalid/runInline', {
    headers: {Authorization:'Bearer test'},
    body: JSON.stringify({code,inputs:{},timeoutSec:60}),
  });
  const reply = await res.json();
  assert.deepEqual(reply.result, [true,true,true], JSON.stringify(reply));
});
