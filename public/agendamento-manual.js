'use strict';
(() => {
  const el = (id) => document.getElementById('mn-' + id);
  const overlay = document.getElementById('m-manual');
  const form = el('form'),
    time = el('hora'),
    day = el('data'),
    staff = el('prof');
  const value = (id) => el(id).value.trim();
  const done = el('done');
  let generation = 0,
    request = 0,
    ready = false,
    saving = false,
    catalog = [];
  let desiredTime = '',
    lastKey = '',
    autoPrice = '',
    doneTimer,
    trigger;

  const service = () => catalog.find((s) => s.nome.trim().toLowerCase() === value('srv').toLowerCase());
  const selection = () => JSON.stringify([day.value, staff.value, service()?.id]);
  function error(message, field) {
    el('error').textContent = message;
    if (field) field.focus();
  }
  function phone() {
    const raw = value('tel');
    const incomplete = raw && raw.replace(/\D/g, '').length < 8;
    el('contact').textContent = incomplete
      ? 'Número incompleto. Se continuar, a reserva ficará sem telefone.'
      : '';
    return incomplete ? '' : raw;
  }
  async function read(url) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 401) throw Error('Sua sessão expirou. Entre novamente no painel.');
    if (!response.ok) throw Error('Não foi possível carregar os dados. Tente novamente.');
    return response.json();
  }
  function resetTime(label, hint) {
    time.replaceChildren(new Option(label, ''));
    time.disabled = true;
    el('slots').textContent = hint;
    lastKey = '';
  }
  async function updateTimes() {
    const id = ++request;
    if (!ready) return;
    el('retry').hidden = true;
    if (!day.value || !day.validity.valid)
      return resetTime('Escolha a data', 'Selecione hoje ou uma data futura.');
    if (!el('prof-wrap').hidden && !staff.value)
      return resetTime('Aguardando', 'Escolha o profissional para ver os horários livres.');
    const key = selection();
    const params = new URLSearchParams({ data: day.value });
    if (staff.value) params.set('funcionario_id', staff.value);
    if (service()) params.set('servico_id', service().id);
    resetTime('Buscando…', 'Consultando a agenda…');
    try {
      const { horarios, duracao, semGrade } = await read('/negocio/horarios-manual?' + params);
      if (request !== id || key !== selection()) return;
      if (!horarios.length) {
        return resetTime(
          'Sem horários',
          semGrade
            ? 'Cadastre seus horários em Configurações.'
            : 'Sem horários livres para essa duração. Tente outra data, serviço ou profissional.',
        );
      }
      time.replaceChildren(new Option('Selecione', ''), ...horarios.map((h) => new Option(h, h)));
      time.disabled = false;
      lastKey = key;
      const available = horarios.includes(desiredTime);
      if (available) time.value = desiredTime;
      el('slots').textContent =
        (desiredTime && !available ? 'O horário anterior está indisponível. ' : '') +
        (horarios.length === 1 ? '1 horário livre' : horarios.length + ' horários livres') +
        ' · ' +
        duracao +
        ' min · Brasília';
      desiredTime = time.value;
    } catch (e) {
      if (id !== request) return;
      resetTime('Indisponível', e.name === 'Error' ? e.message : 'Falha de conexão. Tente novamente.');
      el('retry').hidden = false;
    }
  }
  function serviceChanged() {
    const match = service();
    if (el('valor').value === autoPrice) {
      autoPrice = match?.preco == null ? '' : String(match.preco);
      el('valor').value = autoPrice;
    }
    if (selection() !== lastKey) updateTimes();
  }
  async function prepare() {
    const id = ++generation;
    ++request;
    ready = false;
    el('retry').hidden = true;
    resetTime('Buscando…', 'Carregando serviços e profissionais…');
    try {
      const [a, b] = await Promise.all([read('/servicos'), read('/funcionarios')]);
      if (id !== generation) return;
      catalog = a.servicos;
      el('srv-list').replaceChildren(...catalog.map((s) => new Option(s.nome, s.nome)));
      const active = b.funcionarios.filter((f) => f.ativo);
      staff.replaceChildren(new Option('Selecione…', ''), ...active.map((p) => new Option(p.nome, p.id)));
      if (active.length === 1) staff.value = active[0].id;
      el('prof-wrap').hidden = !active.length;
      ready = true;
      serviceChanged();
    } catch (e) {
      if (id !== generation) return;
      resetTime('Indisponível', e.name === 'Error' ? e.message : 'Falha de conexão. Tente novamente.');
      el('retry').hidden = false;
    }
  }
  window.abrirManual = (date, hour = '') => {
    if (saving) return;
    trigger = document.activeElement;
    form.reset();
    error('');
    done.hidden = true;
    catalog = [];
    autoPrice = '';
    el('srv-list').replaceChildren();
    staff.replaceChildren();
    el('prof-wrap').hidden = true;
    const today = new Date(Date.now() - 10800000).toISOString().slice(0, 10);
    const chosen = paginaAtual === 'agenda' ? document.getElementById('agenda-date').value : '';
    day.min = today;
    day.value = date || (chosen >= today ? chosen : today);
    desiredTime = hour;
    const labels = ptextos();
    el('prof-label').textContent = labels.prof;
    el('srv-label').textContent = labels.servico;
    el('obs').placeholder = labels.obs_manual;
    phone();
    overlay.classList.add('open');
    form.querySelector('.modal-body').scrollTop = 0;
    el('nome').focus({ preventScroll: true });
    prepare();
  };
  function close() {
    if (saving) return;
    ++generation;
    ++request;
    ready = false;
    overlay.classList.remove('open');
    trigger?.focus({ preventScroll: true });
  }
  function showDay(date) {
    done.hidden = true;
    document.getElementById('agenda-search').value = '';
    filtroAg = '';
    document
      .querySelectorAll('#pg-agenda .ag-filter-btn')
      .forEach((btn, i) => btn.classList.toggle('ativo', i === 0));
    if (paginaAtual !== 'agenda') pg('agenda', document.querySelector('.sb-item[onclick*="agenda"]'));
    if (window.AgendaCalendar) window.AgendaCalendar.selectDay(date);
    else carregarAgFull('');
  }
  function success(date, hour) {
    if (paginaAtual === 'agenda') showDay(date);
    if (paginaAtual === 'hoje') carregarHojePg();
    carregarDash();
    done.querySelector('span').textContent =
      'Agendado para ' + date.split('-').reverse().join('/') + ' às ' + hour + '.';
    done.querySelector('button').onclick = () => showDay(date);
    done.hidden = false;
    clearTimeout(doneTimer);
    doneTimer = setTimeout(() => (done.hidden = true), 10000);
  }
  function busy(value) {
    saving = value;
    form.querySelector('.modal-body').inert = value;
    el('save').disabled = el('cancel').disabled = value;
    el('save').textContent = value ? 'Agendando…' : 'Agendar';
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const nome = value('nome'),
      data = day.value,
      horario = time.value;
    if (!nome) return error('Informe o nome do cliente.', el('nome'));
    if (!ready) return error(el('slots').textContent);
    if (!data || !day.validity.valid) return error('Escolha uma data válida a partir de hoje.', day);
    if (!el('prof-wrap').hidden && !staff.value) return error('Selecione o profissional.', staff);
    if (time.disabled) return error(el('slots').textContent);
    if (!horario || lastKey !== selection()) return error('Selecione um horário livre.', time);
    if (!el('valor').validity.valid)
      return error('Confira o valor. Use até duas casas decimais.', el('valor'));
    const item = {
      nome,
      telefone: phone(),
      data,
      horario,
      servico: value('srv'),
      servico_id: service()?.id || null,
      funcionario_id: staff.value || null,
      preco_servico: value('valor') ? Number(value('valor')) : null,
      obs: (value('obs') + (value('nasc') ? ' nasc:' + value('nasc') : '')).trim(),
    };
    busy(true);
    error('');
    try {
      const response = await fetch('/negocio/agendamentos/manual', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
        signal: AbortSignal.timeout(20000),
      });
      const result = await response.json();
      if (!response.ok || !result.sucesso) {
        error(result.erro || 'Não foi possível confirmar a reserva.');
        if (response.status === 409) updateTimes();
        else if (response.status === 400 && /profissional|serviço/i.test(result.erro)) prepare();
        return;
      }
    } catch {
      error('A conexão falhou. Verifique a agenda antes de tentar novamente.');
      return;
    } finally {
      busy(false);
    }
    close();
    success(data, horario);
  };
  form.oninput = () => error('');
  el('tel').oninput = phone;
  time.onchange = () => {
    desiredTime = time.value;
  };
  day.onchange = () => {
    desiredTime = '';
    updateTimes();
  };
  staff.onchange = updateTimes;
  el('srv').oninput = serviceChanged;
  el('retry').onclick = () => (ready ? updateTimes() : prepare());
  el('cancel').onclick = close;
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  form.onkeydown = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') {
      if (e.shiftKey && document.activeElement === el('nome')) {
        e.preventDefault();
        el('save').focus();
      } else if (!e.shiftKey && document.activeElement === el('save')) {
        e.preventDefault();
        el('nome').focus();
      }
    }
  };
  done.lastElementChild.onclick = () => (done.hidden = true);
})();
