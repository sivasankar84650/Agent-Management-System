const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const csv = require('csv-parser');
const xlsx = require('xlsx');
const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = 'your-secret-key'; // In production, use environment variable

// Middleware
app.use(express.json());
app.use(express.static('public'));

// MongoDB connection
mongoose.connect('mongodb://localhost:27017/agentmanagement', {
  useNewUrlParser: true,
  useUnifiedTopology: true
});

// User Schema
const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true }
});

// Agent Schema
const agentSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  mobile: { type: String, required: true },
  password: { type: String, required: true }
});

// Task Schema
const taskSchema = new mongoose.Schema({
  firstName: { type: String, required: true },
  phone: { type: String, required: true },
  notes: { type: String },
  agentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent' }
});

// Models
const User = mongoose.model('User', userSchema);
const Agent = mongoose.model('Agent', agentSchema);
const Task = mongoose.model('Task', taskSchema);

// Authentication middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.sendStatus(401);
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.sendStatus(403);
    }
    req.user = user;
    next();
  });
};

// Routes

// User login
app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    
    // Find user by email
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }
    
    // Check password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }
    
    // Generate JWT token
    const token = jwt.sign({ userId: user._id }, JWT_SECRET, { expiresIn: '1h' });
    
    res.json({ token });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Add agent
app.post('/api/agents', authenticateToken, async (req, res) => {
  try {
    const { name, email, mobile, password } = req.body;
    
    // Check if agent already exists
    const existingAgent = await Agent.findOne({ email });
    if (existingAgent) {
      return res.status(400).json({ message: 'Agent already exists' });
    }
    
    // Hash password
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);
    
    // Create new agent
    const agent = new Agent({
      name,
      email,
      mobile,
      password: hashedPassword
    });
    
    await agent.save();
    
    res.json({ message: 'Agent added successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all agents
app.get('/api/agents', authenticateToken, async (req, res) => {
  try {
    const agents = await Agent.find().select('-password');
    res.json(agents);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Configure multer for file upload
const upload = multer({ 
  dest: 'uploads/',
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['text/csv', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type'));
    }
  }
});

// Upload and distribute CSV
app.post('/api/upload-csv', authenticateToken, upload.single('csvFile'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }
    
    const results = [];
    const fileExtension = req.file.originalname.split('.').pop().toLowerCase();
    
    if (fileExtension === 'csv') {
      // Process CSV file
      const fs = require('fs');
      fs.createReadStream(req.file.path)
        .pipe(csv())
        .on('data', (data) => results.push(data))
        .on('end', async () => {
          await distributeTasks(results);
          fs.unlinkSync(req.file.path);
          res.json({ message: 'CSV processed successfully' });
        });
    } else if (fileExtension === 'xlsx' || fileExtension === 'xls') {
      // Process Excel file
      const workbook = xlsx.readFile(req.file.path);
      const sheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[sheetName];
      const data = xlsx.utils.sheet_to_json(worksheet);
      
      await distributeTasks(data);
      
      const fs = require('fs');
      fs.unlinkSync(req.file.path);
      
      res.json({ message: 'Excel file processed successfully' });
    } else {
      res.status(400).json({ message: 'Invalid file format' });
    }
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Distribute tasks among agents
async function distributeTasks(tasks) {
  try {
    // Get all agents
    const agents = await Agent.find();
    if (agents.length === 0) {
      throw new Error('No agents available');
    }
    
    // Clear existing tasks
    await Task.deleteMany({});
    
    // Distribute tasks equally among agents
    const agentCount = agents.length;
    const distributedTasks = [];
    
    for (let i = 0; i < tasks.length; i++) {
      const agentIndex = i % agentCount;
      const taskData = {
        firstName: tasks[i].FirstName,
        phone: tasks[i].Phone,
        notes: tasks[i].Notes,
        agentId: agents[agentIndex]._id
      };
      
      distributedTasks.push(taskData);
    }
    
    // Insert tasks into database
    await Task.insertMany(distributedTasks);
  } catch (error) {
    throw error;
  }
}

// Get distribution list
app.get('/api/distribution', authenticateToken, async (req, res) => {
  try {
    const agents = await Agent.find();
    const distributionData = [];
    
    for (const agent of agents) {
      const tasks = await Task.find({ agentId: agent._id });
      
      distributionData.push({
        agentId: agent._id,
        agentName: agent.name,
        tasks: tasks
      });
    }
    
    res.json(distributionData);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});