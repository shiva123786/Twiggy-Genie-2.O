// Edit-profile dialog .
(() => {
  const q = (s) => document.querySelector(s);
  const ALL = ['peanut', 'tree_nut', 'dairy', 'gluten', 'egg', 'soy', 'shellfish', 'fish', 'sesame', 'mustard'];
  const options = (list, names = list) => list.map((v, i) => `<option value="${v}">${names[i]}</option>`).join('');
  const dlg = document.createElement('dialog');
  dlg.style.cssText = 'width:min(420px,92vw);border-radius:14px;padding:20px;background:#1f1812;color:#f5ead9;border:1px solid #3a2c20';
  dlg.innerHTML = `<form method="dialog"><h3>Edit profile</h3>
    <label>Name</label><input name="name">
    <label>Diet</label><select name="diet">${options(['veg', 'jain', 'eggetarian', 'nonveg'], ['Vegetarian', 'Jain', 'Eggetarian', 'Non-veg'])}</select>
    <label>City</label><select name="city">${options(['Bengaluru', 'Hyderabad', 'Mumbai', 'Delhi', 'Chennai', 'Pune'])}</select>
    <label>Allergies</label><div>${ALL.map((a) => `<label style="display:inline-block;margin-right:10px"><input type="checkbox" name="allergens" value="${a}" style="width:auto"> ${a.replace('_', ' ')}</label>`).join('')}</div>
    <label>Default budget (₹)</label><input name="budget" type="number" min="50" max="100000" required>
    <label>Address</label><input name="address">
    <div class="err"></div>
    <div style="display:flex;gap:8px;margin-top:14px"><button value="save">Save</button><button type="button" class="ghost" data-close>Cancel</button></div></form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector('form');
  dlg.querySelector('[data-close]').onclick = () => dlg.close();
  const open = async () => {
    const { user } = await api('/api/me');
    for (const k of ['name', 'diet', 'city', 'budget', 'address']) form.elements[k].value = user[k] ?? '';
    form.querySelectorAll('[name=allergens]').forEach((c) => { c.checked = user.allergens.includes(c.value); });
    form.querySelector('.err').textContent = '';
    dlg.showModal();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    try {
      const { user } = await api('/api/me', { method: 'PUT', body: JSON.stringify({ ...Object.fromEntries(f), allergens: f.getAll('allergens'), budget: Number(f.get('budget')) }) });
      renderProfile(user);
      dlg.close();
      sys('Profile updated. Any earlier order preview is cancelled, so ask for a new one.');
    } catch (err) { form.querySelector('.err').textContent = err.message; }
  };
  const edit = document.createElement('button');
  edit.type = 'button'; edit.className = 'ghost'; edit.textContent = '✏️ Edit profile'; edit.style.marginTop = '8px'; edit.onclick = open;
  q('#profile').after(edit);

})();
