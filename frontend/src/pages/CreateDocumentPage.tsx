import { useEffect, useState } from 'react';
import { Form, Input, Select, DatePicker, Button, Row, Col, message, Upload, Table } from 'antd';
import { SaveOutlined, SendOutlined, ArrowLeftOutlined, FolderOpenOutlined, PaperClipOutlined, PlusOutlined } from '@ant-design/icons';
import { useNavigate, useLocation, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../lib/api';
import UserSelect from '../components/UserSelect';

const { TextArea } = Input;

const priorityOptions = [
  { value: 'low', label: 'Thấp' },
  { value: 'normal', label: 'Bình thường' },
  { value: 'high', label: 'Cao' },
  { value: 'urgent', label: 'Khẩn' },
];

interface HeldFile { uid: string; name: string; size: number; type: string; raw: File; }

// Lấy thông báo lỗi dễ đọc từ lỗi axios/backend
function errMsg(e: any): string {
  const m = e?.response?.data?.message;
  if (Array.isArray(m)) return m.join(', ');
  return m || e?.message || 'Có lỗi xảy ra, vui lòng thử lại';
}

export default function CreateDocumentPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const editId = params.id; // /documents/:id/edit
  const isEdit = !!editId;
  const tpl = (location.state as any)?.template;
  const [form] = Form.useForm();
  const [files, setFiles] = useState<HeldFile[]>([]);

  // Nạp hồ sơ hiện tại khi đang ở chế độ sửa (chỉ chạy khi có editId)
  const existing = useQuery({
    queryKey: ['document-edit', editId],
    queryFn: async () => (await api.get(`/documents/${editId}`)).data,
    enabled: isEdit,
  });

  // Điền form khi load xong hồ sơ đang sửa
  useEffect(() => {
    if (!isEdit || !existing.data) return;
    const d = existing.data;
    form.setFieldsValue({
      title: d.title,
      docType: d.docType,
      priority: d.priority || 'normal',
      description: d.description,
      orgUnit: d.orgUnit,
      dueDate: d.dueDate ? dayjs(d.dueDate) : undefined,
      assignedToId: d.assignedToId,
      approver2: d.approverQueue?.[0],
      approver3: d.approverQueue?.[1],
      approver4: d.approverQueue?.[2],
      ccUserIds: d.ccUserIds,
    });
  }, [isEdit, existing.data, form]);

  const createMutation = useMutation({ mutationFn: (values: any) => api.post('/documents', values) });
  const updateMutation = useMutation({ mutationFn: (values: any) => api.patch(`/documents/${editId}`, values) });

  // Đang xử lý Lưu/Gửi (gồm cả upload file + gửi duyệt) — khoá nút để tránh bấm 2 lần tạo hồ sơ trùng
  const [busy, setBusy] = useState(false);
  // Hồ sơ đã được tạo ở lần bấm trước (nếu bước sau lỗi) → bấm lại sẽ cập nhật, không tạo mới
  const [createdId, setCreatedId] = useState<string | undefined>(editId);

  // Tạo hồ sơ (hoặc cập nhật nếu đã có) + upload các file đính kèm mới
  const persist = async () => {
    const values = await form.validateFields();
    const nextApproverIds = [values.approver2, values.approver3, values.approver4].filter(Boolean);
    const { approver2, approver3, approver4, ...rest } = values;
    const payload = { ...rest, nextApproverIds, dueDate: values.dueDate?.toISOString() };
    let doc: any;
    if (isEdit) {
      const { data } = await updateMutation.mutateAsync(payload);
      doc = data;
    } else if (createdId) {
      const { data } = await api.patch(`/documents/${createdId}`, payload);
      doc = data;
    } else {
      const { data } = await createMutation.mutateAsync(payload);
      doc = data;
      setCreatedId(doc.id);
    }
    // Upload từng file; file nào xong thì bỏ khỏi danh sách để bấm lại không upload trùng
    for (const f of files) {
      const fd = new FormData();
      fd.append('file', f.raw);
      try {
        await api.post(`/files/upload/${doc.id}`, fd);
      } catch (e) {
        throw new Error(`Hồ sơ đã lưu nhưng tải file "${f.name}" thất bại: ${errMsg(e)}`);
      }
      setFiles((prev) => prev.filter((x) => x.uid !== f.uid));
    }
    return doc;
  };

  // Chạy 1 thao tác với khoá nút + báo lỗi rõ ràng (trước đây lỗi bị nuốt, màn hình đứng im)
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      if (e?.errorFields) return; // lỗi validate form — antd đã tô đỏ ô cần nhập
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = () => run(async () => {
    await persist();
    message.success('Đã lưu nháp');
    navigate('/draft');
  });
  const handleSubmit = () => run(async () => {
    const doc = await persist();
    try {
      await api.post(`/documents/${doc.id}/submit`);
    } catch (e) {
      throw new Error(`Hồ sơ đã lưu nhưng gửi duyệt thất bại: ${errMsg(e)}`);
    }
    message.success('Đã gửi duyệt hồ sơ');
    navigate('/outbox');
  });

  const labelCol = { flex: '150px' };
  const wrapperCol = { flex: 1 };

  return (
    <div>
      {/* Thanh tiêu đề */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 12, borderBottom: '2px solid #f0f0f0', marginBottom: 20 }}>
        <span style={{ fontSize: 18, fontWeight: 600, color: '#E4002B' }}>▦ {isEdit ? `Sửa hồ sơ nháp${existing.data?.code ? ` — ${existing.data.code}` : ''}` : `Hồ sơ ${tpl ? `— ${tpl.name}` : ''}`}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button shape="circle" icon={<ArrowLeftOutlined />} onClick={() => navigate(-1)} style={{ color: '#E4002B', borderColor: '#E4002B' }} />
          <Button shape="circle" icon={<PlusOutlined />} onClick={() => { form.resetFields(); setFiles([]); }} type="primary" />
        </div>
      </div>

      <Form form={form} labelCol={labelCol} wrapperCol={wrapperCol} labelAlign="left" colon={false} labelWrap
        initialValues={{
          priority: tpl?.priority || 'normal',
          docType: tpl?.docType || 'Trình ký PDF có sẵn',
          status: 'Lưu nháp',
          workflow: 'Quy trình PDF có sẵn',
          // Điền sẵn từ biểu mẫu
          description: tpl?.description,
          orgUnit: tpl?.orgUnit,
          assignedToId: tpl?.assignedToId,
          approver2: tpl?.nextApproverIds?.[0],
          approver3: tpl?.nextApproverIds?.[1],
          approver4: tpl?.nextApproverIds?.[2],
          ccUserIds: tpl?.ccUserIds,
        }}>
        <Row gutter={40}>
          <Col xs={24} md={12}>
            <Form.Item name="title" label="Tiêu đề" required rules={[{ required: true, message: 'Nhập tiêu đề' }]}>
              <Input />
            </Form.Item>
            <Form.Item name="priority" label="Ưu tiên" required>
              <Select options={priorityOptions} />
            </Form.Item>
            <Form.Item name="orgUnit" label="Bộ phận" required rules={[{ required: true, message: 'Nhập bộ phận' }]}>
              <Input placeholder="Tên bộ phận/phòng ban cần duyệt" />
            </Form.Item>
            <Form.Item name="dueDate" label="Thời hạn thực hiện">
              <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
            </Form.Item>
            <Form.Item name="assignedToId" label="Chuyển tới 1" required rules={[{ required: true, message: 'Chọn người duyệt cấp 1' }]}
              tooltip="Người duyệt cấp 1 — hồ sơ được chuyển tới duyệt trước (VD: Trưởng phòng)">
              <UserSelect placeholder="VD: Trưởng phòng — tìm theo tên/email" />
            </Form.Item>
            <Form.Item name="approver2" label="Chuyển tới 2"
              tooltip="Người duyệt cấp 2 (tùy chọn) — chỉ hiện Nhân viên Phòng Kế toán">
              <UserSelect role="staff" orgUnit="Phòng Kế toán" placeholder="Chỉ chọn Nhân viên Phòng Kế toán" />
            </Form.Item>
            <Form.Item name="approver3" label="Chuyển tới 3"
              tooltip="Người duyệt cấp 3 (tùy chọn) — chỉ hiện Trưởng phòng Kế toán">
              <UserSelect role="manager" orgUnit="Phòng Kế toán" placeholder="Chỉ chọn Trưởng phòng Kế toán" />
            </Form.Item>
            <Form.Item name="approver4" label="Chuyển tới 4"
              tooltip="Người duyệt cấp 4 (tùy chọn) — BẮT BUỘC là Ban Giám đốc; chỉ hiện người thuộc Ban Giám đốc">
              <UserSelect role="director" placeholder="Chỉ chọn Ban Giám đốc" />
            </Form.Item>
            <Form.Item name="description" label="Mô tả">
              <TextArea rows={3} />
            </Form.Item>
          </Col>

          <Col xs={24} md={12}>
            <Form.Item name="docType" label="Loại yêu cầu" required>
              <Input />
            </Form.Item>
            <Form.Item label="Tờ trình đính kèm">
              <Upload
                showUploadList={false}
                beforeUpload={(file) => {
                  setFiles((prev) => [...prev, { uid: file.uid, name: file.name, size: file.size, type: file.type, raw: file }]);
                  return false;
                }}
              >
                <Input
                  readOnly
                  value={files[0]?.name || ''}
                  placeholder="Chọn tệp tải lên"
                  suffix={<FolderOpenOutlined style={{ color: '#E4002B' }} />}
                  style={{ cursor: 'pointer' }}
                />
              </Upload>
            </Form.Item>
            <Form.Item name="status" label="Trạng thái">
              <Input disabled />
            </Form.Item>
            <Form.Item name="workflow" label="Quy trình">
              <Input disabled />
            </Form.Item>
            <Form.Item name="ccUserIds" label="Người liên quan">
              <UserSelect mode="multiple" placeholder="Chọn người được xem hồ sơ" />
            </Form.Item>
          </Col>
        </Row>
      </Form>

      {/* Nút thao tác — căn giữa */}
      <div style={{ display: 'flex', justifyContent: 'center', gap: 12, margin: '8px 0 28px' }}>
        <Button danger type="primary" icon={<SaveOutlined />} onClick={handleSaveDraft} loading={busy} disabled={busy}>Lưu</Button>
        <Button type="primary" icon={<SendOutlined />} onClick={handleSubmit} loading={busy} disabled={busy}>Gửi duyệt</Button>
      </div>

      {/* File mẫu từ biểu mẫu — chỉ hiện khi tạo hồ sơ từ biểu mẫu và có file mẫu */}
      {tpl?.templateFiles?.length ? (
        <div style={{ background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 4, padding: '10px 14px', marginBottom: 16 }}>
          <div style={{ marginBottom: 6, fontWeight: 600, color: '#d46b08' }}>
            📎 File mẫu của biểu mẫu — tải về để tham khảo/chỉnh sửa rồi đính kèm bên dưới
          </div>
          {tpl.templateFiles.map((f: any) => (
            <a key={f.key} onClick={async () => {
              try {
                const { data } = await api.get(`/templates/${tpl.id}/files/url`, { params: { key: f.key } });
                window.open(data.url, '_blank');
              } catch { message.error('Không tải được file mẫu'); }
            }} style={{ display: 'inline-block', marginRight: 12, cursor: 'pointer' }}>
              📄 {f.originalName}
            </a>
          ))}
        </div>
      ) : null}

      {/* Bảng tài liệu liên quan — header đỏ */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <span style={{ fontWeight: 600, borderBottom: '2px solid #E4002B', paddingBottom: 4 }}>Tài liệu liên quan đính kèm</span>
        <Upload
          showUploadList={false}
          beforeUpload={(file) => {
            setFiles((prev) => [...prev, { uid: file.uid, name: file.name, size: file.size, type: file.type, raw: file }]);
            return false;
          }}
        >
          <Button danger type="primary" icon={<PaperClipOutlined />}>Đính kèm</Button>
        </Upload>
      </div>
      <Table
        rowKey="uid"
        size="small"
        dataSource={files}
        locale={{ emptyText: 'Không có dữ liệu' }}
        pagination={false}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: '#', render: (_t, _r, i) => i + 1, width: 60 },
          { title: 'Tên tài liệu', dataIndex: 'name' },
          { title: 'Kiểu dữ liệu', dataIndex: 'type', render: (v: string) => v || '—' },
          { title: 'Kích thước (MB)', dataIndex: 'size', render: (v: number) => (v / 1048576).toFixed(2) },
          {
            title: 'Thao tác', width: 100,
            render: (_t, r: HeldFile) => (
              <Button size="small" danger onClick={() => setFiles((prev) => prev.filter((f) => f.uid !== r.uid))}>Xóa</Button>
            ),
          },
        ]}
        components={{ header: { cell: (props: any) => <th {...props} style={{ ...props.style, background: '#E4002B', color: '#fff', fontWeight: 600 }} /> } }}
      />
    </div>
  );
}
